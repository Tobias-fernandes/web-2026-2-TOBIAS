/**
 * `localStorage` for the server, backed by DynamoDB.
 *
 * The data layer the site has always run on (`src/services/mock`) keeps every
 * collection in `localStorage`, under one key per enterprise and collection.
 * On the server the same code runs against this shim: a request loads the
 * keys of one enterprise (plus the global register) from DynamoDB into memory,
 * the unchanged repository/report/sign-up code reads and writes them, and the
 * keys that changed are written back. One implementation of the rules, the
 * reports and the tenant scoping, on both sides.
 *
 * Table layout (partition key `pk`, sort key `sk`):
 *   pk = "T#<enterpriseId>", sk = storage key   one item per tenant collection
 *   pk = "G",               sk = storage key    global register (enterprises)
 *   pk = "EMAIL#<email>",   sk = "EJ"           which enterprise an e-mail belongs to
 */
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import {
  BatchWriteCommand,
  DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  QueryCommand,
} from "@aws-sdk/lib-dynamodb";
import { DEMO_STORAGE_PREFIX } from "@/config/storage";

const TABLE = process.env.DATA_TABLE ?? "";
export const db = DynamoDBDocumentClient.from(new DynamoDBClient({}), {
  marshallOptions: { removeUndefinedValues: true },
});

/**
 * A `Storage` whose keys are own enumerable properties, because
 * `clearTenant` walks `Object.keys(localStorage)` the way a browser allows.
 */
class MemoryStorage {
  #dirty = new Set<string>();

  constructor(initial: Record<string, string>) {
    Object.assign(this, initial);
  }

  get length() {
    return Object.keys(this).length;
  }
  key(index: number) {
    return Object.keys(this)[index] ?? null;
  }
  getItem(key: string): string | null {
    return Object.prototype.hasOwnProperty.call(this, key)
      ? (this as unknown as Record<string, string>)[key]
      : null;
  }
  setItem(key: string, value: string) {
    (this as unknown as Record<string, string>)[key] = String(value);
    this.#dirty.add(key);
  }
  removeItem(key: string) {
    delete (this as unknown as Record<string, string>)[key];
    this.#dirty.add(key);
  }
  clear() {
    for (const key of Object.keys(this)) this.removeItem(key);
  }
  dirtyKeys() {
    return [...this.#dirty];
  }
}

export type ServerStorage = MemoryStorage;

/** Where a storage key lives in the table, or null for keys never persisted. */
function locate(key: string): { pk: string; sk: string } | null {
  if (!key.startsWith(DEMO_STORAGE_PREFIX)) return null; // session, active EJ…
  const rest = key.slice(DEMO_STORAGE_PREFIX.length);
  const colon = rest.indexOf(":");
  return colon === -1
    ? { pk: "G", sk: key }
    : { pk: `T#${rest.slice(0, colon)}`, sk: key };
}

async function queryPartition(pk: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  let start: Record<string, unknown> | undefined;
  do {
    const res = await db.send(
      new QueryCommand({
        TableName: TABLE,
        KeyConditionExpression: "pk = :pk",
        ExpressionAttributeValues: { ":pk": pk },
        ExclusiveStartKey: start,
      }),
    );
    for (const item of res.Items ?? []) out[item.sk as string] = item.value as string;
    start = res.LastEvaluatedKey;
  } while (start);
  return out;
}

/** Installs a fresh `localStorage` holding the global register and, if given, one tenant. */
export async function openStorage(enterpriseId: string | null): Promise<ServerStorage> {
  const [global, tenant] = await Promise.all([
    queryPartition("G"),
    enterpriseId ? queryPartition(`T#${enterpriseId}`) : Promise.resolve({}),
  ]);
  const storage = new MemoryStorage({ ...global, ...tenant });
  (globalThis as { localStorage?: unknown }).localStorage = storage;
  return storage;
}

/** Writes back every key the request changed. Returns the keys written. */
export async function persist(storage: ServerStorage): Promise<string[]> {
  const writes = storage
    .dirtyKeys()
    .map((key) => ({ key, place: locate(key), value: storage.getItem(key) }))
    .filter((w) => w.place);

  for (let i = 0; i < writes.length; i += 25) {
    const batch = writes.slice(i, i + 25).map(({ place, value }) =>
      value === null
        ? { DeleteRequest: { Key: place! } }
        : { PutRequest: { Item: { ...place!, value } } },
    );
    await db.send(new BatchWriteCommand({ RequestItems: { [TABLE]: batch } }));
  }
  return writes.map((w) => w.key);
}

export async function enterpriseForEmail(email: string): Promise<string | null> {
  const res = await db.send(
    new GetCommand({ TableName: TABLE, Key: { pk: `EMAIL#${email.toLowerCase()}`, sk: "EJ" } }),
  );
  return (res.Item?.enterpriseId as string | undefined) ?? null;
}

export async function indexEmails(enterpriseId: string, emails: string[]): Promise<void> {
  await Promise.all(
    emails.map((email) =>
      db.send(
        new PutCommand({
          TableName: TABLE,
          Item: { pk: `EMAIL#${email.trim().toLowerCase()}`, sk: "EJ", enterpriseId },
        }),
      ),
    ),
  );
}
