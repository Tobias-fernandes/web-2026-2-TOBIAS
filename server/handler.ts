/**
 * The system's data API — every route the front end's `apiDataLayer` and
 * `apiOnboarding` call, behind api.<site>/ on the HTTP API.
 *
 * Authenticated routes carry the Cognito **id token** (the JWT authorizer has
 * already verified it); the enterprise served is the one the token's e-mail
 * belongs to, looked up on the server — never something the client names.
 * The work itself is done by the same repositories, rules and reports the site
 * ships in `src/services/mock`, running over a DynamoDB-backed `localStorage`
 * (see storage.ts).
 *
 * Public routes: POST /signup, GET /signup/cnpj-taken.
 * Environment: DATA_TABLE, COGNITO_USER_POOL_ID.
 */
process.env.TZ = "America/Sao_Paulo"; // "today" is a Brazilian day, as in the browser.

import {
  AdminCreateUserCommand,
  AdminSetUserPasswordCommand,
  CognitoIdentityProviderClient,
} from "@aws-sdk/client-cognito-identity-provider";
import { DEMO_STORAGE_PREFIX, writeActiveEnterpriseId } from "@/config/storage";
import type { Member } from "@/domain/types";
import { mockDataLayer as data } from "@/services/mock/mockDataLayer";
import { resolveSessionProfileByEmail } from "@/services/mock/sessionProfile";
import { readCollectionOrSeed } from "@/services/mock/tenantStorage";
import { mockOnboarding } from "@/services/onboarding/mockOnboarding";
import type { SignUpInput } from "@/services/onboarding/types";
import {
  enterpriseForEmail,
  indexEmails,
  openStorage,
  persist,
  type ServerStorage,
} from "./storage";

const cognito = new CognitoIdentityProviderClient({});
const USER_POOL_ID = process.env.COGNITO_USER_POOL_ID ?? "";

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

interface HttpEvent {
  rawPath: string;
  rawQueryString?: string;
  body?: string;
  isBase64Encoded?: boolean;
  requestContext: {
    http: { method: string };
    authorizer?: { jwt?: { claims?: Record<string, string> } };
  };
}

const json = (statusCode: number, body: unknown) => ({
  statusCode,
  headers: { "Content-Type": "application/json" },
  body: body === undefined ? "" : JSON.stringify(body),
});

function readBody(event: HttpEvent): unknown {
  if (!event.body) return undefined;
  const text = event.isBase64Encoded
    ? Buffer.from(event.body, "base64").toString("utf8")
    : event.body;
  try {
    return JSON.parse(text);
  } catch {
    throw new HttpError(400, "Corpo da requisição não é um JSON válido.");
  }
}

/* Resources ---------------------------------------------------------------- */

const RESOURCES = {
  courses: data.courses,
  "work-areas": data.workAreas,
  cycles: data.cycles,
  members: data.members,
  memberships: data.memberships,
  clients: data.clients,
  deals: data.deals,
  projects: data.projects,
  allocations: data.allocations,
  "time-entries": data.timeEntries,
  finance: data.finance,
  "calendar-events": data.calendarEvents,
} as const;

type AnyRepo = {
  list(): Promise<unknown>;
  get(id: string): Promise<unknown>;
  create(input: unknown): Promise<unknown>;
  update(id: string, input: unknown): Promise<unknown>;
  remove(id: string): Promise<void>;
  listBy?(filter: Record<string, string>): Promise<unknown>;
};

async function route(
  method: string,
  parts: string[],
  query: Record<string, string>,
  body: unknown,
): Promise<unknown> {
  const [head, id, action] = parts;
  const b = (body ?? {}) as Record<string, never>;

  if (head === "enterprise" && method === "GET" && !id) return data.enterprise.current();

  if (head === "reports" && method === "GET") {
    const scope = query;
    switch (id) {
      case "dashboard":
        return data.reports.dashboardMetrics(scope);
      case "workload":
        return data.reports.workloadByMember(scope);
      case "project-margins":
        return data.reports.projectMargins(query.cycleId);
      case "hours-by-category":
        return data.reports.hoursByCategory(scope);
      case "funnel":
        return data.reports.funnel(scope);
      case "cash-flow":
        return data.reports.cashFlow(scope);
      case "cycles":
        if (action && parts[3] === "progress") return data.reports.cycleProgress(action);
    }
    throw new HttpError(404, "Relatório não encontrado.");
  }

  if (head === "members" && id === "admissions" && method === "POST") {
    return data.members.admit(b);
  }

  const repo = RESOURCES[head as keyof typeof RESOURCES] as unknown as AnyRepo | undefined;
  if (!repo) throw new HttpError(404, `Rota /${parts.join("/")} não existe.`);

  if (action && method === "PATCH") {
    if (head === "deals" && action === "stage")
      return data.deals.changeStage(id, b.stage, b.lossReason ?? undefined);
    if (head === "projects" && action === "status") return data.projects.changeStatus(id, b.status);
    if (head === "finance" && action === "settlement") return data.finance.settle(id, b.paidAt);
    if (head === "calendar-events" && action === "cancellation")
      return data.calendarEvents.cancel(id, b.cancelled);
    throw new HttpError(404, "Ação não encontrada.");
  }

  if (!id) {
    if (method === "GET")
      return Object.keys(query).length && repo.listBy ? repo.listBy(query) : repo.list();
    if (method === "POST") return repo.create(body);
  } else {
    if (method === "GET") return repo.get(id);
    if (method === "PUT") return repo.update(id, body);
    if (method === "DELETE") return repo.remove(id);
  }
  throw new HttpError(405, `Método ${method} não suportado aqui.`);
}

/* Cognito ------------------------------------------------------------------ */

const cognitoErrorName = (err: unknown) => (err as { name?: string })?.name ?? "";

/** The president's password account. Never overwrites an account that already exists. */
async function createPresidentLogin(input: SignUpInput["president"]): Promise<void> {
  try {
    await cognito.send(
      new AdminCreateUserCommand({
        UserPoolId: USER_POOL_ID,
        Username: input.email.trim().toLowerCase(),
        MessageAction: "SUPPRESS",
        UserAttributes: [
          { Name: "email", Value: input.email.trim().toLowerCase() },
          { Name: "email_verified", Value: "true" },
          { Name: "name", Value: input.name.trim() },
        ],
      }),
    );
  } catch (err) {
    // Already has an account (e.g. signed in before): keep its own password.
    if (cognitoErrorName(err) === "UsernameExistsException") return;
    throw err;
  }
  try {
    await cognito.send(
      new AdminSetUserPasswordCommand({
        UserPoolId: USER_POOL_ID,
        Username: input.email.trim().toLowerCase(),
        Password: input.password,
        Permanent: true,
      }),
    );
  } catch (err) {
    if (cognitoErrorName(err) === "InvalidPasswordException") {
      throw new HttpError(
        400,
        "A senha precisa ter 8 caracteres ou mais, com letra maiúscula, minúscula e número.",
      );
    }
    throw err;
  }
}

/** An admitted member gets an e-mail from Cognito with a temporary password. */
async function inviteMember(email: string, name: string): Promise<void> {
  try {
    await cognito.send(
      new AdminCreateUserCommand({
        UserPoolId: USER_POOL_ID,
        Username: email.trim().toLowerCase(),
        DesiredDeliveryMediums: ["EMAIL"],
        UserAttributes: [
          { Name: "email", Value: email.trim().toLowerCase() },
          { Name: "email_verified", Value: "true" },
          { Name: "name", Value: name.trim() },
        ],
      }),
    );
  } catch (err) {
    // Existing account, or the lab blocking e-mail: Google sign-in still works.
    console.warn("invite skipped", { email, reason: cognitoErrorName(err) });
  }
}

/* Handler ------------------------------------------------------------------ */

const ACCOUNTS_KEY = `${DEMO_STORAGE_PREFIX}accounts`;
const SESSION_KEYS = ["altotech:session:v3"];

async function signUp(body: unknown) {
  const input = body as SignUpInput;
  if (!input?.president?.email) throw new HttpError(400, "Dados do cadastro incompletos.");
  if (await enterpriseForEmail(input.president.email)) {
    throw new HttpError(409, "Este e-mail já pertence a uma empresa júnior.");
  }

  const storage = await openStorage(null);
  try {
    await mockOnboarding.signUp(input);
  } catch (err) {
    throw new HttpError(409, err instanceof Error ? err.message : "Cadastro recusado.");
  }
  // The demo kept a password list and a browser session; neither belongs on a server.
  storage.removeItem(ACCOUNTS_KEY);
  for (const key of SESSION_KEYS) storage.removeItem(key);

  await createPresidentLogin(input.president);
  await persist(storage);

  const enterpriseId = findNewEnterprise(storage);
  if (enterpriseId) await indexEmails(enterpriseId, [input.president.email]);
  return undefined;
}

/** The tenant key `signUp` just wrote: altotech:demo:v4:<ej>:members */
function findNewEnterprise(storage: ServerStorage): string | null {
  const key = storage
    .dirtyKeys()
    .find((k) => k.startsWith(DEMO_STORAGE_PREFIX) && k.endsWith(":members"));
  return key ? key.slice(DEMO_STORAGE_PREFIX.length).split(":")[0] : null;
}

async function cnpjTaken(query: Record<string, string>) {
  await openStorage(null);
  return mockOnboarding.isCnpjTaken(query.cnpj ?? "");
}

export const handler = async (event: HttpEvent) => {
  const method = event.requestContext.http.method;
  const parts = event.rawPath.split("/").filter(Boolean);
  const query = Object.fromEntries(new URLSearchParams(event.rawQueryString ?? ""));

  // CORS preflight: API Gateway adds the CORS headers; it only needs a 2xx.
  if (method === "OPTIONS") return { statusCode: 204, body: "" };

  try {
    if (parts[0] === "signup") {
      if (method === "POST" && parts.length === 1) return json(201, await signUp(readBody(event)));
      if (method === "GET" && parts[1] === "cnpj-taken") return json(200, await cnpjTaken(query));
      throw new HttpError(404, "Rota não encontrada.");
    }

    const claims = event.requestContext.authorizer?.jwt?.claims ?? {};
    const email = claims.email?.toLowerCase();
    if (!email) throw new HttpError(401, "Token sem e-mail: envie o id token do Cognito.");

    const enterpriseId = await enterpriseForEmail(email);
    if (!enterpriseId) {
      throw new HttpError(
        404,
        "Sua conta ainda não pertence a nenhuma empresa júnior. Cadastre a sua EJ ou peça à presidência para te admitir com este e-mail.",
      );
    }

    const storage = await openStorage(enterpriseId);
    writeActiveEnterpriseId(enterpriseId);

    if (parts[0] === "me" && method === "GET") {
      const profile = resolveSessionProfileByEmail(enterpriseId, email);
      if (!profile) {
        throw new HttpError(404, "Sua conta não tem cargo na gestão vigente. Fale com a presidência da sua EJ.");
      }
      return json(200, { enterpriseId, profile });
    }

    const membersBefore = new Set(
      readCollectionOrSeed<Member>("members", []).map((m) => m.email.toLowerCase()),
    );

    let result: unknown;
    try {
      result = await route(method, parts, query, readBody(event));
    } catch (err) {
      if (err instanceof HttpError) throw err;
      const message = err instanceof Error ? err.message : "Operação recusada.";
      throw new HttpError(/not found/i.test(message) ? 404 : 409, message);
    }

    const written = await persist(storage);
    if (written.some((key) => key.endsWith(":members"))) {
      const members = readCollectionOrSeed<Member>("members", []);
      await indexEmails(enterpriseId, members.map((m) => m.email));
      if (parts[0] === "members" && parts[1] === "admissions") {
        for (const m of members.filter((m) => !membersBefore.has(m.email.toLowerCase()))) {
          await inviteMember(m.email, m.name);
        }
      }
    }

    return method === "DELETE" ? { statusCode: 204, body: "" } : json(200, result ?? null);
  } catch (err) {
    if (err instanceof HttpError) return json(err.status, { message: err.message });
    console.error("data api failure", err);
    return json(500, { message: "Erro interno ao processar a requisição." });
  }
};
