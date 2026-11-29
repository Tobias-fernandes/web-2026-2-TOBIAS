/**
 * Autorizador do chat — API Gateway WebSocket, rota $connect.
 *
 * O navegador não consegue mandar cabeçalho numa conexão WebSocket, então o
 * token de acesso do Cognito vem na query string:
 *   wss://chat.tobiasff.feliz.web.ufersa.dev.br?token=<access token JWT>
 *
 * O token é verificado aqui, sem dependências: assinatura RS256 contra as
 * chaves públicas (JWKS) do User Pool, emissor, uso "access", app client e
 * validade. Válido → política Allow e o `sub` do usuário no contexto, que o
 * API Gateway entrega em requestContext.authorizer a toda mensagem daquela
 * conexão (é a chave da memória do agente). Inválido → "Unauthorized" e o
 * API Gateway recusa a conexão com 401.
 *
 * Tipo: REQUEST · identity source: route.request.querystring.token
 * Ambiente: COGNITO_USER_POOL_ID, COGNITO_CLIENT_ID.
 * Runtime: Node.js 22.x · Role: LabRole.
 */
import { createPublicKey, verify } from "node:crypto";

const REGION = process.env.AWS_REGION ?? "us-east-1";
const USER_POOL_ID = process.env.COGNITO_USER_POOL_ID;
const CLIENT_ID = process.env.COGNITO_CLIENT_ID;
const ISSUER = `https://cognito-idp.${REGION}.amazonaws.com/${USER_POOL_ID}`;

/* Cognito token check ---------------------------------------------------- */

/**
 * The User Pool's public signing keys, by `kid`. Fetched once per warm
 * container: Cognito rotates them rarely, and a `kid` we have not seen yet
 * triggers one refetch before the token is rejected.
 */
let jwksCache = null;

const loadSigningKeys = async (force = false) => {
  if (jwksCache && !force) return jwksCache;
  const res = await fetch(`${ISSUER}/.well-known/jwks.json`);
  if (!res.ok) throw new Error(`JWKS ${res.status}`);
  const { keys } = await res.json();
  jwksCache = new Map(
    keys.map((jwk) => [jwk.kid, createPublicKey({ key: jwk, format: "jwk" })]),
  );
  return jwksCache;
};

const decodePart = (part) =>
  JSON.parse(Buffer.from(part, "base64url").toString("utf8"));

/**
 * Returns the token's claims when it is a live access token issued by our User
 * Pool to our app client — and throws, saying why, on anything else.
 */
const verifyAccessToken = async (token) => {
  const parts = String(token ?? "").split(".");
  if (parts.length !== 3) throw new Error("malformed token");
  const [headerPart, payloadPart, signaturePart] = parts;

  const header = decodePart(headerPart);
  if (header.alg !== "RS256") throw new Error(`unexpected alg ${header.alg}`);

  let key = (await loadSigningKeys()).get(header.kid);
  if (!key) key = (await loadSigningKeys(true)).get(header.kid);
  if (!key) throw new Error("unknown signing key");

  const signed = Buffer.from(`${headerPart}.${payloadPart}`);
  const signature = Buffer.from(signaturePart, "base64url");
  if (!verify("RSA-SHA256", signed, key, signature)) {
    throw new Error("bad signature");
  }

  const claims = decodePart(payloadPart);
  if (claims.iss !== ISSUER) throw new Error("wrong issuer");
  if (claims.token_use !== "access") throw new Error("not an access token");
  if (claims.client_id !== CLIENT_ID) throw new Error("wrong app client");
  if (claims.exp * 1000 <= Date.now()) throw new Error("expired");
  return claims;
};

/* Handler ---------------------------------------------------------------- */

export const handler = async (event) => {
  try {
    const claims = await verifyAccessToken(event.queryStringParameters?.token);
    console.log("chat allow", { sub: claims.sub });
    return {
      principalId: claims.sub,
      policyDocument: {
        Version: "2012-10-17",
        Statement: [
          { Action: "execute-api:Invoke", Effect: "Allow", Resource: event.methodArn },
        ],
      },
      context: { sub: claims.sub, username: claims.username ?? "" },
    };
  } catch (err) {
    console.warn("chat deny", { reason: err.message });
    throw new Error("Unauthorized");
  }
};
