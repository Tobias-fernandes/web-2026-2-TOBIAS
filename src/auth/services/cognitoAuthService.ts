import {
  AuthenticationDetails,
  CognitoUser,
  CognitoUserPool,
  type CognitoUserSession,
} from "amazon-cognito-identity-js";
import { env, isUsingMockData } from "@/config/env";
import type { Session, User } from "@/domain/types";
import { listEnterprises } from "@/services/mock/enterprises";
import {
  resolveDemoGuestProfile,
  resolveSessionProfileByEmail,
  type AuthenticatedMember,
} from "@/services/mock/sessionProfile";
import { AuthError } from "./AuthError";
import { cognitoStorage } from "./cognitoStorage";
import { NewPasswordRequiredError } from "./NewPasswordRequiredError";
import type { AuthService, Credentials, NewPasswordChallenge } from "./types";

/**
 * Authentication through Amazon Cognito — SRP, straight from the browser.
 *
 * The password never leaves this tab as plaintext: `authenticateUser` runs the
 * Secure Remote Password protocol, a zero-knowledge proof, against Cognito's
 * public API directly. No backend sits in this path and none is needed — the
 * app client has no secret to protect, which is what a public SPA client is
 * for. What the backend *is* needed for is anything that writes the tenant
 * claim (`custom:ejId`): sign-up and invitations, both elsewhere.
 *
 * Cargo and diretoria are not read from the token — Cognito only knows `sub`,
 * `email` and `custom:ejId`; a position belongs to a management, and baking it
 * into a token that outlives the handover would let a former finance director
 * keep the ledger until the token expired. Until the backend exists to resolve
 * that from the real membership data, `resolveSessionProfileByEmail` resolves
 * it from the same local mock data `mockAuthService` already reads — real
 * identity, demo org chart. Swapping that one lookup for a call to the backend
 * is the entire migration once it exists.
 */
let pool: CognitoUserPool | null = null;

function isConfigured(): boolean {
  return Boolean(env.cognito.userPoolId && env.cognito.clientId);
}

export function getPool(): CognitoUserPool {
  if (!isConfigured()) {
    throw new AuthError(
      "Cognito ainda não está configurado. Cadastre VITE_COGNITO_USER_POOL_ID e " +
        "VITE_COGNITO_CLIENT_ID, ou use VITE_AUTH_SOURCE=mock para a demonstração.",
    );
  }
  pool ??= new CognitoUserPool({
    UserPoolId: env.cognito.userPoolId,
    ClientId: env.cognito.clientId,
    Storage: cognitoStorage,
  });
  return pool;
}

function userFor(email: string): CognitoUser {
  return new CognitoUser({
    Username: email.trim(),
    Pool: getPool(),
    Storage: cognitoStorage,
  });
}

/**
 * Cognito's own wording is meant for a developer reading CloudWatch, not for
 * whoever is stuck on the login screen. Mapped to the same messages
 * `mockAuthService` already uses, so which service answered is not something
 * the reader can tell from the wording.
 */
function describeFailure(err: unknown): string {
  const code = err instanceof Error ? err.name : "";
  const message = err instanceof Error ? err.message : "";
  switch (code) {
    case "NotAuthorizedException":
    case "UserNotFoundException":
      return "E-mail ou senha incorretos.";
    case "UserNotConfirmedException":
      return "Sua conta ainda não foi confirmada. Fale com a presidência da sua EJ.";
    case "PasswordResetRequiredException":
      return "Sua senha precisa ser redefinida. Fale com a presidência da sua EJ.";
    case "InvalidPasswordException":
      return describePasswordPolicyFailure(message);
    default:
      return message || "Não foi possível entrar.";
  }
}

/**
 * What each fragment of Cognito's `InvalidPasswordException` means, in the
 * reader's language — its own message never is: "Password does not conform to
 * policy: Password must have uppercase characters".
 */
const PASSWORD_POLICY_REASONS: Record<string, string> = {
  "Password must have uppercase characters": "ter letra maiúscula",
  "Password must have lowercase characters": "ter letra minúscula",
  "Password must have numeric characters": "ter número",
  "Password must have symbol characters": "ter símbolo (ex.: ! @ # $)",
  "Password not long enough": "ser mais longa",
};

function describePasswordPolicyFailure(message: string): string {
  const reason = message.split(":").at(-1)?.trim();
  const translated = reason && PASSWORD_POLICY_REASONS[reason];

  return translated
    ? `A senha precisa ${translated}.`
    : "A senha não atende aos requisitos da sua EJ. Tente uma com letras maiúsculas, minúsculas, números e símbolos.";
}

/**
 * Which enterprise a federated (Google) account belongs to, found by e-mail.
 *
 * A Google sign-in creates its Cognito user on the spot, and nothing in that
 * path writes `custom:ejId` — so the tenant is looked up the same way cargo
 * already is: by the e-mail a presidency registered the member under. Only
 * for federated accounts, whose e-mail Google has already verified; a
 * password account without the claim is still refused outright.
 */
function findMemberByEmail(
  email: string,
): { enterpriseId: string; profile: AuthenticatedMember } | null {
  for (const enterprise of listEnterprises()) {
    const profile = resolveSessionProfileByEmail(enterprise.id, email);
    if (profile) return { enterpriseId: enterprise.id, profile };
  }
  return null;
}

interface ServerProfile {
  enterpriseId: string;
  profile: AuthenticatedMember;
}

/**
 * Who the signed-in person is in their enterprise, asked of the data API.
 *
 * The server finds the enterprise from the e-mail in the id token and the
 * position from that enterprise's own records — the same lookup the demo does
 * locally, but over data every member of the EJ shares.
 */
async function fetchServerProfile(idToken: string): Promise<ServerProfile> {
  let response: Response;
  try {
    response = await fetch(`${env.apiUrl.replace(/\/$/, "")}/me`, {
      headers: { Authorization: `Bearer ${idToken}`, Accept: "application/json" },
    });
  } catch {
    throw new AuthError("Não foi possível falar com o servidor. Verifique sua conexão.");
  }
  const body = (await response.json().catch(() => null)) as
    | (ServerProfile & { message?: string })
    | null;
  if (!response.ok || !body?.profile) {
    throw new AuthError(body?.message ?? "Não foi possível carregar seu perfil.");
  }
  return body;
}

/** Turns a live Cognito session into the domain `Session`, resolving cargo along the way. */
export async function toDomainSession(
  cognitoSession: CognitoUserSession,
): Promise<Session> {
  const claims = cognitoSession.getIdToken().decodePayload();
  const claimedEnterpriseId = claims["custom:ejId"] as string | undefined;
  const email = claims["email"] as string | undefined;
  const sub = claims["sub"] as string | undefined;
  const isFederated = Array.isArray(claims["identities"]);

  if (!email || !sub || (isUsingMockData && !claimedEnterpriseId && !isFederated)) {
    throw new AuthError(
      "Sua conta não está associada a nenhuma empresa júnior. Fale com o suporte.",
    );
  }

  const idToken = cognitoSession.getIdToken().getJwtToken();
  const match = !isUsingMockData
    ? await fetchServerProfile(idToken)
    : claimedEnterpriseId
    ? {
        enterpriseId: claimedEnterpriseId,
        profile: resolveSessionProfileByEmail(claimedEnterpriseId, email),
      }
      : (findMemberByEmail(email) ??
        (isFederated ? resolveDemoGuestProfile() : null));
  // Only the demo lends a position to a Google account nobody admitted.
  const isGuest =
    isUsingMockData &&
    Boolean(match && !claimedEnterpriseId && !findMemberByEmail(email));
  const enterpriseId = match?.enterpriseId;
  const profile = match?.profile;
  if (!enterpriseId || !profile) {
    throw new AuthError(
      "Sua conta não tem cargo na gestão vigente. Fale com a presidência da sua EJ.",
    );
  }

  const user: User = {
    id: sub,
    enterpriseId,
    // A guest borrows the demo president's position, not their identity.
    name: isGuest ? ((claims["name"] as string | undefined) ?? email) : profile.name,
    email,
    role: profile.role,
    workAreaId: profile.workAreaId,
    directorates: profile.directorates,
    areaName: profile.areaName,
    avatarUrl: profile.avatarUrl ?? (claims["picture"] as string | undefined) ?? null,
    providerAvatarUrl: (claims["picture"] as string | undefined) ?? null,
    memberId: profile.memberId,
  };

  return {
    user,
    accessToken: cognitoSession.getAccessToken().getJwtToken(),
    idToken,
    expiresAt: cognitoSession.getAccessToken().getExpiration() * 1000,
  };
}

/**
 * Wraps a Cognito challenge call in a promise that resolves to the domain
 * `Session`, mapping success through `toDomainSession` and failure through
 * `describeFailure`.
 *
 * `signIn` and `completeNewPassword` both reduce to "call one SDK method, get
 * a session or an error back" — this is that shape written once. `invoke`
 * gets `resolve`/`reject` directly, rather than a fixed callback pair, so a
 * caller that needs an extra challenge branch (`signIn`'s
 * `newPasswordRequired`) can still route into the same `reject`.
 */
function toSessionPromise(
  invoke: (
    resolve: (session: CognitoUserSession) => void,
    reject: (err: unknown) => void,
  ) => void,
): Promise<Session> {
  return new Promise((resolve, reject) => {
    invoke((session) => {
      toDomainSession(session).then(resolve, reject);
    }, reject);
  });
}

export const cognitoAuthService: AuthService = {
  signIn({ email, password }: Credentials) {
    const cognitoUser = userFor(email);
    const details = new AuthenticationDetails({
      Username: email.trim(),
      Password: password,
    });

    return toSessionPromise((onSuccess, reject) =>
      cognitoUser.authenticateUser(details, {
        onSuccess,
        onFailure: (err) => reject(new AuthError(describeFailure(err))),
        // An administrator-created account's forced first sign-in: the
        // credentials were correct, but Cognito will not issue a session
        // until a real password replaces the temporary one.
        newPasswordRequired: () => {
          const challenge: NewPasswordChallenge = {
            email: email.trim(),
            token: cognitoUser,
          };
          reject(new NewPasswordRequiredError(challenge));
        },
      }),
    );
  },

  completeNewPassword(challenge: NewPasswordChallenge, newPassword: string) {
    const cognitoUser = challenge.token as CognitoUser;

    return toSessionPromise((onSuccess, reject) =>
      cognitoUser.completeNewPasswordChallenge(
        newPassword,
        {},
        {
          onSuccess,
          onFailure: (err) => reject(new AuthError(describeFailure(err))),
        },
      ),
    );
  },

  signOut() {
    const cognitoUser = getPool().getCurrentUser();
    if (!cognitoUser) return Promise.resolve();

    // Passing a callback makes the SDK revoke the refresh token at Cognito
    // before clearing the tab, so a copy taken from storage stops minting new
    // access tokens the moment the reader signs out. The SDK only clears local
    // data on the success path; on failure (offline, session already expired)
    // the callback-less `signOut` clears it anyway — the reader asked to leave.
    return new Promise<void>((resolve) => {
      cognitoUser.signOut((err?: Error) => {
        if (err) cognitoUser.signOut();
        resolve();
      });
    });
  },

  restore() {
    if (!isConfigured()) return Promise.resolve(null);

    const cognitoUser = getPool().getCurrentUser();
    if (!cognitoUser) return Promise.resolve(null);

    return new Promise<Session | null>((resolve) => {
      cognitoUser.getSession(
        (err: Error | null, session: CognitoUserSession | null) => {
          if (err || !session || !session.isValid()) {
            resolve(null);
            return;
          }
          // A valid session whose account has nowhere to resolve a cargo —
          // the same situation `signIn` refuses outright. On restore there is
          // no form to show an error on, so the reader is simply signed out
          // and finds out why the next time they try to sign in.
          toDomainSession(session).then(resolve, () => resolve(null));
        },
      );
    });
  },
};
