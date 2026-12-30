import { createHash, randomBytes, randomUUID } from "node:crypto";

import { getDb, type DbExecutor } from "../db/connection.ts";

export const API_KEY_PREFIX = "sud_";

/** Shown in the list so a key can be recognised without storing the key. */
const KEY_PREFIX_EXTRA = 6;

export const API_KEY_NAME_MAX_LENGTH = 80;

export type ApiPrincipal = {
  keyId: string;
  user: { email: string; id: string; name: string };
};

export type ApiKeyRecord = {
  createdAt: number;
  id: string;
  keyLast4: string;
  keyPrefix: string;
  lastUsedAt: number | null;
  name: string;
  ownerEmail: string;
  ownerName: string;
  revokedAt: number | null;
};

export type CreatedApiKey = {
  createdAt: number;
  id: string;
  key: string;
  keyLast4: string;
  keyPrefix: string;
  name: string;
};

const LAST_USED_REFRESH_SECONDS = 60;

const KEY_COLUMNS = `
  k.id,
  k.name,
  k.key_prefix AS "keyPrefix",
  k.key_last4 AS "keyLast4",
  k.created_at AS "createdAt",
  k.last_used_at AS "lastUsedAt",
  k.revoked_at AS "revokedAt",
  u.email AS "ownerEmail",
  u.name AS "ownerName"
`;

export function hashApiKey(key: string): string {
  return createHash("sha256").update(key).digest("hex");
}

export function formatApiKeyHint(keyPrefix: string, keyLast4: string): string {
  return `${keyPrefix}…${keyLast4}`;
}

/**
 * The optional label an administrator typed. Blank becomes "API key".
 * Anything that is not short text is refused, rather than cut down in silence.
 */
export function readApiKeyLabel(
  body: unknown,
): { error: string; ok: false } | { name: string; ok: true } {
  if (body === null || body === undefined) {
    return { name: "API key", ok: true };
  }

  if (typeof body !== "object" || Array.isArray(body)) {
    return { error: "Send a label as text, or leave it out.", ok: false };
  }

  const value = "name" in body ? body.name : undefined;

  if (value === undefined || value === null || value === "") {
    return { name: "API key", ok: true };
  }

  if (typeof value !== "string") {
    return { error: "The label has to be text.", ok: false };
  }

  const name = value.trim();

  if (name.length === 0) {
    return { name: "API key", ok: true };
  }

  if (name.length > API_KEY_NAME_MAX_LENGTH) {
    return {
      error: `Use a label of ${String(API_KEY_NAME_MAX_LENGTH)} characters or fewer.`,
      ok: false,
    };
  }

  return { name, ok: true };
}

/** A new key and the only pieces of it that are stored. The key is returned once. */
export function generateApiKeyMaterial(): {
  key: string;
  keyHash: string;
  keyLast4: string;
  keyPrefix: string;
} {
  const key = `${API_KEY_PREFIX}${randomBytes(32).toString("base64url")}`;

  return {
    key,
    keyHash: hashApiKey(key),
    keyLast4: key.slice(-4),
    keyPrefix: key.slice(0, API_KEY_PREFIX.length + KEY_PREFIX_EXTRA),
  };
}

/**
 * Creates a key for this account. The account is who the API acts as.
 * Callers must already have checked that the account is an administrator.
 * Returns the key once. Only its hash is stored, so it cannot be shown again.
 */
export async function createApiKey(
  userId: string,
  name: string,
  database: DbExecutor = getDb(),
): Promise<CreatedApiKey> {
  const material = generateApiKeyMaterial();
  const id = randomUUID();
  const result = await database.query<{ createdAt: number }>(
    `INSERT INTO api_keys (
       id, user_id, name, key_prefix, prefix, key_last4, key_hash, scope, created_at
     )
     VALUES ($1, $2, $3, $4, $4, $5, $6, 'write', extract(epoch from now())::bigint)
     RETURNING created_at AS "createdAt"`,
    [id, userId, name, material.keyPrefix, material.keyLast4, material.keyHash],
  );

  return {
    createdAt: result.rows[0]?.createdAt ?? Math.floor(Date.now() / 1000),
    id,
    key: material.key,
    keyLast4: material.keyLast4,
    keyPrefix: material.keyPrefix,
    name,
  };
}

/** Every key on this install, newest living keys first. Administrators only. */
export async function listApiKeys(
  database: DbExecutor = getDb(),
): Promise<ApiKeyRecord[]> {
  const result = await database.query<ApiKeyRecord>(
    `SELECT ${KEY_COLUMNS}
     FROM api_keys k
     JOIN "user" u ON u.id = k.user_id
     ORDER BY (k.revoked_at IS NULL) DESC, k.created_at DESC`,
  );

  return result.rows;
}

/**
 * Revokes one key. Any administrator may revoke any key: a revoked key
 * fails the next request, because authentication reads revoked_at each time.
 * Returns the key that was revoked, or null when there was nothing to revoke.
 */
export async function revokeApiKey(
  keyId: string,
  database: DbExecutor = getDb(),
): Promise<ApiKeyRecord | null> {
  const result = await database.query<ApiKeyRecord>(
    `UPDATE api_keys k
     SET revoked_at = extract(epoch from now())::bigint
     FROM "user" u
     WHERE k.id = $1
       AND k.revoked_at IS NULL
       AND u.id = k.user_id
     RETURNING ${KEY_COLUMNS}`,
    [keyId],
  );

  return result.rows[0] ?? null;
}

export function readBearerToken(request: Request): string | null {
  const header = request.headers.get("authorization");
  const match = header ? /^Bearer\s+(\S+)$/i.exec(header) : null;

  return match?.[1] ?? null;
}

export async function authenticateApiRequest(
  request: Request,
): Promise<ApiPrincipal | null> {
  const token = readBearerToken(request);

  if (!token?.startsWith(API_KEY_PREFIX)) {
    return null;
  }

  const result = await getDb().query<{
    email: string;
    keyId: string;
    lastUsedAt: number | null;
    name: string;
    userId: string;
  }>(
    `SELECT k.id AS "keyId", k.last_used_at AS "lastUsedAt",
            u.id AS "userId", u.email, u.name
     FROM api_keys k JOIN "user" u ON u.id = k.user_id
     WHERE k.key_hash = $1 AND k.revoked_at IS NULL`,
    [hashApiKey(token)],
  );
  const row = result.rows[0];

  if (!row) {
    return null;
  }

  const now = Math.floor(Date.now() / 1000);

  if (!row.lastUsedAt || now - row.lastUsedAt > LAST_USED_REFRESH_SECONDS) {
    await getDb().query(
      `UPDATE api_keys SET last_used_at = $1 WHERE id = $2 AND revoked_at IS NULL`,
      [now, row.keyId],
    );
  }

  return {
    keyId: row.keyId,
    user: { email: row.email, id: row.userId, name: row.name },
  };
}
