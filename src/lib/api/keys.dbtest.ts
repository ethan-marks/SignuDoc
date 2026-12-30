import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { registerHooks } from "node:module";
import path from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import type pg from "pg";

import type { createAppAuth as CreateAppAuth } from "../auth/server.ts";
import { replaceDbPoolForTests } from "../db/connection.ts";
import { openTestDatabase } from "../db/test-database.ts";
import { clearRateLimitStoreForTests } from "../security/rate-limit.ts";
import { listSystemAuditEvents } from "../services/system-audit.ts";
import { invalidateSettingsCache } from "../settings.ts";
import { hashApiKey } from "./keys.ts";

// An administrator generates a key, calls the public API with it, then
// revokes it. A member cannot do any of that. Run with `npm run test:db`.

const BASE_URL = "http://localhost:3997";
const PASSWORD = "a long enough passphrase";

const env = {
  APP_URL: BASE_URL,
  BETTER_AUTH_SECRET: "test-secret-that-is-long-enough-for-better-auth-0123",
  BETTER_AUTH_URL: BASE_URL,
  EMAIL_DRIVER: "capture",
  NODE_ENV: "test",
};

const srcDir = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith("@/")) {
      return nextResolve(
        pathToFileURL(path.join(srcDir, `${specifier.slice(2)}.ts`)).href,
        context,
      );
    }

    if (/^next\/[a-z-]+$/.test(specifier)) {
      return nextResolve(`${specifier}.js`, context);
    }

    return nextResolve(specifier, context);
  },
});

type Cookies = Map<string, string>;

type CreatedPayload = {
  created?: {
    createdAt: number;
    id: string;
    key: string;
    keyLast4: string;
    keyPrefix: string;
    name: string;
  };
  error?: string;
};

let database: pg.Pool;
let replaced: pg.Pool | null = null;
let auth: ReturnType<typeof CreateAppAuth>;
let createKey: (request: Request) => Promise<Response>;
let listKeys: (request: Request) => Promise<Response>;
let revokeKey: (
  request: Request,
  context: { params: Promise<{ id: string }> },
) => Promise<Response>;
let listWebhooks: (request: Request) => Promise<Response>;
const createdUsers: string[] = [];
let previousRequireTwoFactor: boolean | null = null;
let address = 10;

function cookieHeader(cookies: Cookies): string {
  return [...cookies].map(([name, value]) => `${name}=${value}`).join("; ");
}

function absorbCookies(response: Response, cookies: Cookies) {
  for (const line of response.headers.getSetCookie()) {
    const [pair] = line.split(";");
    const index = pair?.indexOf("=") ?? -1;

    if (!pair || index < 0) {
      continue;
    }

    const name = pair.slice(0, index).trim();
    const value = pair.slice(index + 1).trim();

    if (value === "" || /max-age=0/i.test(line)) {
      cookies.delete(name);
    } else {
      cookies.set(name, value);
    }
  }
}

function nextAddress(): string {
  address += 1;
  return `203.0.113.${String(address)}`;
}

async function signIn(email: string): Promise<Cookies> {
  const cookies: Cookies = new Map();
  const response = await auth.handler(
    new Request(`${BASE_URL}/api/auth/sign-in/email`, {
      body: JSON.stringify({ email, password: PASSWORD }),
      headers: {
        "content-type": "application/json",
        origin: BASE_URL,
        "user-agent": "api-key dbtest",
        "x-forwarded-for": nextAddress(),
      },
      method: "POST",
    }),
  );

  absorbCookies(response, cookies);
  assert.equal(response.status, 200, await response.clone().text());
  return cookies;
}

async function createVerifiedUser(role: "admin" | "user") {
  const context = await auth.$context;
  const id = randomUUID();
  const email = `${id}@example.test`;

  createdUsers.push(id);
  await database.query(
    `insert into "user" (id, name, email, "emailVerified", role) values ($1, $2, $3, true, $4)`,
    [id, role === "admin" ? "Ada Admin" : "Pat Member", email, role],
  );
  await database.query(
    `insert into account (id, "accountId", "providerId", "userId", password) values ($1, $2, 'credential', $2, $3)`,
    [randomUUID(), id, await context.password.hash(PASSWORD)],
  );

  return { email, id };
}

function request(
  path: string,
  cookies: Cookies,
  method = "GET",
  body?: unknown,
): Request {
  return new Request(`${BASE_URL}${path}`, {
    body: body === undefined ? undefined : JSON.stringify(body),
    headers: {
      "content-type": "application/json",
      cookie: cookieHeader(cookies),
      origin: BASE_URL,
      "user-agent": "api-key dbtest",
      "x-forwarded-for": nextAddress(),
    },
    method,
  });
}

before(async () => {
  for (const [name, value] of Object.entries(env)) {
    process.env[name] = value;
  }

  database = await openTestDatabase();
  replaced = replaceDbPoolForTests(database);
  invalidateSettingsCache();
  clearRateLimitStoreForTests();

  const settings = await database.query<{ require_two_factor: boolean }>(
    `select require_two_factor from public.app_settings where id`,
  );

  previousRequireTwoFactor = settings.rows[0]?.require_two_factor ?? null;

  if (previousRequireTwoFactor === true) {
    await database.query(
      `update public.app_settings set require_two_factor = false where id`,
    );
    invalidateSettingsCache();
  }

  const { createAppAuth } = await import("../auth/server.ts");

  auth = createAppAuth({ database, env, includeNextCookies: false });

  const adminRoute =
    await import("../../app/api/admin/legacy-api-keys/route.ts");
  const revokeRoute =
    await import("../../app/api/admin/legacy-api-keys/[id]/revoke/route.ts");
  const webhooksRoute = await import("../../app/api/v1/webhooks/route.ts");

  createKey = adminRoute.POST;
  listKeys = adminRoute.GET;
  revokeKey = revokeRoute.POST;
  listWebhooks = webhooksRoute.GET;
});

after(async () => {
  if (createdUsers.length > 0) {
    await database.query(
      `delete from public."user" where id = any($1::text[])`,
      [createdUsers],
    );
  }

  if (previousRequireTwoFactor === true) {
    await database.query(
      `update public.app_settings set require_two_factor = true where id`,
    );
  }

  replaceDbPoolForTests(replaced ?? database);
  await database.end();
});

test("an administrator's key authenticates an API call until it is revoked", async () => {
  const admin = await createVerifiedUser("admin");
  const cookies = await signIn(admin.email);
  const createdResponse = await createKey(
    request("/api/admin/legacy-api-keys", cookies, "POST", {
      name: " Contracts ",
    }),
  );
  const created = (await createdResponse.json()) as CreatedPayload;

  assert.equal(createdResponse.status, 201, JSON.stringify(created));

  const secret = created.created?.key ?? "";

  assert.equal(created.created?.name, "Contracts");
  assert.equal(secret.startsWith("sud_"), true);
  assert.equal(created.created?.keyPrefix, secret.slice(0, 10));
  assert.equal(created.created?.keyLast4, secret.slice(-4));

  const stored = await database.query<{ row: string }>(
    `select row_to_json(k)::text as row from api_keys k where id = $1`,
    [created.created?.id],
  );
  const row = stored.rows[0]?.row ?? "";

  assert.equal(row.includes(secret), false);
  assert.equal(row.includes(hashApiKey(secret)), true);

  const authed = await listWebhooks(
    new Request(`${BASE_URL}/api/v1/webhooks`, {
      headers: { authorization: `Bearer ${secret}` },
    }),
  );

  assert.equal(authed.status, 200, await authed.clone().text());

  const used = await database.query<{ last_used_at: number | null }>(
    `select last_used_at from api_keys where id = $1`,
    [created.created?.id],
  );

  assert.equal(typeof used.rows[0]?.last_used_at, "number");

  const eventsBeforeRevoke = await listSystemAuditEvents(
    { limit: 20 },
    database,
  );

  assert.equal(
    eventsBeforeRevoke.some(
      (event) =>
        event.event === "api_key_created" &&
        event.actorUserId === admin.id &&
        event.metadata?.keyId === created.created?.id &&
        !JSON.stringify(event.metadata).includes(secret),
    ),
    true,
  );

  const revokeResponse = await revokeKey(
    request(
      `/api/admin/legacy-api-keys/${created.created?.id ?? ""}/revoke`,
      cookies,
      "POST",
    ),
    { params: Promise.resolve({ id: created.created?.id ?? "" }) },
  );

  assert.equal(revokeResponse.status, 200, await revokeResponse.clone().text());

  const denied = await listWebhooks(
    new Request(`${BASE_URL}/api/v1/webhooks`, {
      headers: { authorization: `Bearer ${secret}` },
    }),
  );
  const deniedBody = (await denied.json()) as {
    error?: { code?: string };
  };

  assert.equal(denied.status, 401);
  assert.equal(deniedBody.error?.code, "unauthorized");

  const events = await listSystemAuditEvents({ limit: 20 }, database);

  assert.equal(
    events.some(
      (event) =>
        event.event === "api_key_revoked" &&
        event.actorUserId === admin.id &&
        event.metadata?.keyId === created.created?.id &&
        !JSON.stringify(event.metadata).includes(secret),
    ),
    true,
  );
});

test("a member cannot list, create or revoke API keys", async () => {
  const admin = await createVerifiedUser("admin");
  const member = await createVerifiedUser("user");
  const adminCookies = await signIn(admin.email);
  const memberCookies = await signIn(member.email);
  const createdResponse = await createKey(
    request("/api/admin/legacy-api-keys", adminCookies, "POST", {
      name: "Kept",
    }),
  );
  const created = (await createdResponse.json()) as CreatedPayload;

  assert.equal(createdResponse.status, 201, JSON.stringify(created));

  const secret = created.created?.key ?? "";
  const keyId = created.created?.id ?? "";

  const listed = await listKeys(
    request("/api/admin/legacy-api-keys", memberCookies),
  );
  const createdByMember = await createKey(
    request("/api/admin/legacy-api-keys", memberCookies, "POST", {
      name: "Nope",
    }),
  );
  const revokedByMember = await revokeKey(
    request(
      `/api/admin/legacy-api-keys/${keyId}/revoke`,
      memberCookies,
      "POST",
    ),
    { params: Promise.resolve({ id: keyId }) },
  );

  assert.equal(listed.status, 403);
  assert.equal(createdByMember.status, 403);
  assert.equal(revokedByMember.status, 403);

  const stillWorks = await listWebhooks(
    new Request(`${BASE_URL}/api/v1/webhooks`, {
      headers: { authorization: `Bearer ${secret}` },
    }),
  );

  assert.equal(stillWorks.status, 200, await stillWorks.clone().text());

  const anonymous = await createKey(
    request("/api/admin/legacy-api-keys", new Map(), "POST", { name: "Nope" }),
  );

  assert.equal(anonymous.status, 401);
});
