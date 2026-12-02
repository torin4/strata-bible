import { createSign } from "node:crypto";

// Server-only Firestore access with a service account, for work that runs with no signed-in
// caller (the daily note scheduler). The rest of the app deliberately has no firebase-admin
// dependency and reads Firestore under the caller's own ID token; this keeps that shape:
// plain REST, with an OAuth access token minted from the service account key. The token
// bypasses security rules, so only scheduler and API code that has already authenticated
// the caller may use it. Kept free of `@/` imports so the codec is testable in isolation.

interface ServiceAccount {
  clientEmail: string;
  privateKey: string;
  projectId: string;
}

// FIREBASE_SERVICE_ACCOUNT_KEY holds the JSON key file from Firebase console -> Project
// settings -> Service accounts -> Generate new private key. Either the raw JSON or its
// base64 encoding is accepted, because some dashboards mangle multi-line values.
function serviceAccount(): ServiceAccount | null {
  const raw = process.env.FIREBASE_SERVICE_ACCOUNT_KEY;
  if (!raw) return null;
  try {
    const text = raw.trim().startsWith("{")
      ? raw
      : Buffer.from(raw, "base64").toString("utf8");
    const json = JSON.parse(text) as {
      client_email?: string;
      private_key?: string;
      project_id?: string;
    };
    const projectId =
      json.project_id ?? process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID;
    if (!json.client_email || !json.private_key || !projectId) return null;
    return {
      clientEmail: json.client_email,
      privateKey: json.private_key.replace(/\\n/g, "\n"),
      projectId,
    };
  } catch {
    return null;
  }
}

export function isAdminConfigured(): boolean {
  return serviceAccount() !== null;
}

let cachedToken: { token: string; expiresAt: number } | null = null;

function b64url(input: string | Buffer): string {
  return Buffer.from(input)
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

async function accessToken(account: ServiceAccount): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  if (cachedToken && cachedToken.expiresAt - 60 > now) return cachedToken.token;
  const header = b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claims = b64url(
    JSON.stringify({
      iss: account.clientEmail,
      scope: "https://www.googleapis.com/auth/datastore",
      aud: "https://oauth2.googleapis.com/token",
      iat: now,
      exp: now + 3600,
    }),
  );
  const signer = createSign("RSA-SHA256");
  signer.update(`${header}.${claims}`);
  const assertion = `${header}.${claims}.${b64url(signer.sign(account.privateKey))}`;
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion,
    }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`Service account token failed: ${res.status}`);
  const data = (await res.json()) as {
    access_token: string;
    expires_in: number;
  };
  cachedToken = { token: data.access_token, expiresAt: now + data.expires_in };
  return data.access_token;
}

// ---------------------------------------------------------------------------
// Typed value codec: plain JS <-> Firestore REST `Value`.
// ---------------------------------------------------------------------------

export interface FsValue {
  nullValue?: null;
  booleanValue?: boolean;
  integerValue?: string;
  doubleValue?: number;
  timestampValue?: string;
  stringValue?: string;
  referenceValue?: string;
  arrayValue?: { values?: FsValue[] };
  mapValue?: { fields?: Record<string, FsValue> };
}

export type Plain =
  | null
  | boolean
  | number
  | string
  | Date
  | Plain[]
  | { [key: string]: Plain };

export function toValue(value: Plain): FsValue {
  if (value === null) return { nullValue: null };
  if (typeof value === "boolean") return { booleanValue: value };
  if (typeof value === "number") {
    return Number.isInteger(value)
      ? { integerValue: String(value) }
      : { doubleValue: value };
  }
  if (typeof value === "string") return { stringValue: value };
  if (value instanceof Date) return { timestampValue: value.toISOString() };
  if (Array.isArray(value)) {
    return { arrayValue: { values: value.map(toValue) } };
  }
  return { mapValue: { fields: toFields(value) } };
}

export function toFields(data: {
  [key: string]: Plain | undefined;
}): Record<string, FsValue> {
  const fields: Record<string, FsValue> = {};
  for (const [key, value] of Object.entries(data)) {
    if (value !== undefined) fields[key] = toValue(value);
  }
  return fields;
}

export function fromValue(value: FsValue): Plain {
  if ("stringValue" in value) return value.stringValue ?? "";
  if ("integerValue" in value) return Number(value.integerValue);
  if ("doubleValue" in value) return value.doubleValue ?? 0;
  if ("booleanValue" in value) return Boolean(value.booleanValue);
  if ("timestampValue" in value) return new Date(value.timestampValue ?? 0);
  if ("referenceValue" in value) return value.referenceValue ?? "";
  if ("arrayValue" in value) {
    return (value.arrayValue?.values ?? []).map(fromValue);
  }
  if ("mapValue" in value) return fromFields(value.mapValue?.fields ?? {});
  return null;
}

export function fromFields(fields: Record<string, FsValue>): {
  [key: string]: Plain;
} {
  const out: { [key: string]: Plain } = {};
  for (const [key, value] of Object.entries(fields))
    out[key] = fromValue(value);
  return out;
}

// ---------------------------------------------------------------------------
// Document operations. Paths are relative to the database root, e.g. "users/abc/daily/x".
// ---------------------------------------------------------------------------

export interface AdminDoc {
  id: string;
  path: string;
  data: { [key: string]: Plain };
  updateTime?: string;
}

export class FirestoreAdminUnconfigured extends Error {}

async function ctx(): Promise<{ base: string; token: string; root: string }> {
  const account = serviceAccount();
  if (!account) {
    throw new FirestoreAdminUnconfigured(
      "FIREBASE_SERVICE_ACCOUNT_KEY is not set.",
    );
  }
  const root = `projects/${account.projectId}/databases/(default)/documents`;
  return {
    base: `https://firestore.googleapis.com/v1/${root}`,
    root,
    token: await accessToken(account),
  };
}

function encodePath(path: string): string {
  return path.split("/").map(encodeURIComponent).join("/");
}

interface RestDoc {
  name: string;
  fields?: Record<string, FsValue>;
  updateTime?: string;
}

function toAdminDoc(doc: RestDoc, root: string): AdminDoc {
  const path = doc.name.slice(root.length + 1);
  return {
    id: path.split("/").pop() ?? "",
    path,
    data: fromFields(doc.fields ?? {}),
    updateTime: doc.updateTime,
  };
}

async function call(
  url: string,
  init: RequestInit & { token: string },
): Promise<Response> {
  const { token, ...rest } = init;
  return fetch(url, {
    ...rest,
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    signal: AbortSignal.timeout(10_000),
  });
}

export async function adminGet(path: string): Promise<AdminDoc | null> {
  const { base, token, root } = await ctx();
  const res = await call(`${base}/${encodePath(path)}`, { token });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`Firestore get ${res.status}`);
  return toAdminDoc((await res.json()) as RestDoc, root);
}

// One page of a collection's documents. Listing needs no index.
export async function adminList(
  collectionPath: string,
  pageToken?: string,
  pageSize = 100,
): Promise<{ docs: AdminDoc[]; nextPageToken?: string }> {
  const { base, token, root } = await ctx();
  const params = new URLSearchParams({ pageSize: String(pageSize) });
  if (pageToken) params.set("pageToken", pageToken);
  const res = await call(`${base}/${encodePath(collectionPath)}?${params}`, {
    token,
  });
  if (res.status === 404) return { docs: [] };
  if (!res.ok) throw new Error(`Firestore list ${res.status}`);
  const data = (await res.json()) as {
    documents?: RestDoc[];
    nextPageToken?: string;
  };
  return {
    docs: (data.documents ?? []).map((d) => toAdminDoc(d, root)),
    nextPageToken: data.nextPageToken,
  };
}

// The newest documents of a collection by a timestamp field. A single-field order needs only
// Firestore's automatic index.
export async function adminLatest(
  collectionPath: string,
  orderField: string,
  limit: number,
): Promise<AdminDoc[]> {
  const { base, token, root } = await ctx();
  const segments = collectionPath.split("/");
  const collectionId = segments.pop() ?? "";
  const parent = segments.length
    ? `${base}/${encodePath(segments.join("/"))}`
    : base;
  const res = await call(`${parent}:runQuery`, {
    token,
    method: "POST",
    body: JSON.stringify({
      structuredQuery: {
        from: [{ collectionId }],
        orderBy: [
          { field: { fieldPath: orderField }, direction: "DESCENDING" },
        ],
        limit,
      },
    }),
  });
  if (!res.ok) throw new Error(`Firestore query ${res.status}`);
  const rows = (await res.json()) as Array<{ document?: RestDoc }>;
  return rows.flatMap((row) =>
    row.document ? [toAdminDoc(row.document, root)] : [],
  );
}

export interface WriteOptions {
  // Only these top-level fields are written; others are left alone (a merge).
  mergeFields?: string[];
  // Fail unless the document does (true) or does not (false) exist.
  exists?: boolean;
  // Fail unless the document was last written at exactly this time (an optimistic lock).
  updateTime?: string;
}

// Create or update a document. Returns false when a precondition failed, which callers use
// as a lock: two overlapping scheduler runs cannot both claim the same note.
export async function adminWrite(
  path: string,
  data: { [key: string]: Plain | undefined },
  options: WriteOptions = {},
): Promise<boolean> {
  const { base, token } = await ctx();
  const params = new URLSearchParams();
  for (const field of options.mergeFields ?? []) {
    params.append("updateMask.fieldPaths", field);
  }
  if (options.exists !== undefined) {
    params.set("currentDocument.exists", String(options.exists));
  }
  if (options.updateTime) {
    params.set("currentDocument.updateTime", options.updateTime);
  }
  const query = params.toString();
  const res = await call(
    `${base}/${encodePath(path)}${query ? `?${query}` : ""}`,
    {
      token,
      method: "PATCH",
      body: JSON.stringify({ fields: toFields(data) }),
    },
  );
  if (res.status === 400 || res.status === 404 || res.status === 409) {
    // FAILED_PRECONDITION surfaces as 400, NOT_FOUND on exists=true as 404, and
    // ALREADY_EXISTS as 409. Only treat them as a lost race when a precondition was set.
    if (options.exists !== undefined || options.updateTime) return false;
  }
  if (!res.ok) throw new Error(`Firestore write ${res.status}`);
  return true;
}

export async function adminDelete(path: string): Promise<void> {
  const { base, token } = await ctx();
  const res = await call(`${base}/${encodePath(path)}`, {
    token,
    method: "DELETE",
  });
  if (!res.ok && res.status !== 404) {
    throw new Error(`Firestore delete ${res.status}`);
  }
}

// A bearer token that Firestore REST accepts for reads the scheduler makes on a user's behalf
// (their synced Stripe docs), so the entitlement helpers in server-auth can be reused.
export async function adminBearer(): Promise<string> {
  return (await ctx()).token;
}
