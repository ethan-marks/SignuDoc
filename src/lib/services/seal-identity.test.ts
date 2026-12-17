import assert from "node:assert/strict";
import { generateKeyPairSync, X509Certificate } from "node:crypto";
import test from "node:test";

import forge from "node-forge";

import type { DbPool } from "../db/connection.ts";
import { invalidateSettingsCache, type AppSettings } from "../settings.ts";
import type { EnvSource } from "../utils/env.ts";
import { createSelfSignedSealIdentity } from "./pdf-seal.ts";
import {
  encryptPrivateKey,
  getSealIdentity,
  resetSealIdentityCache,
  secretKeyFor,
} from "./seal-identity.ts";

// Must stay the same string as KEY_CONTEXT in seal-identity.ts. The seal
// private key is encrypted with a key derived for this purpose.
const SEAL_KEY_CONTEXT = "signudoc/seal-key/v1";

const env: EnvSource = {
  BETTER_AUTH_SECRET: "unit-test-secret-0123456789abcdef",
  NODE_ENV: "test",
};

type StoredSealKey = {
  certificatePem: string;
  createdAt: number;
  encryptedPrivateKey: string;
  id: string;
  retiredAt: number | null;
};

function storedSettings(organizationName: string): AppSettings {
  return {
    allowedEmailDomains: [],
    brandColor: null,
    emailReadyAt: null,
    logoVersion: null,
    organizationName,
    part11Mode: false,
    privacyUrl: null,
    requireTwoFactor: false,
    retentionDays: null,
    senderAddress: null,
    sessionIdleMinutes: null,
    sessionMaxHours: null,
    setupCompletedAt: null,
    signupMode: "closed",
    supportAddress: null,
    termsUrl: null,
  };
}

function useOrganization(organizationName: string): AppSettings | null {
  const cache = globalThis.__signudocSettingsCache;

  if (!cache) {
    throw new Error("Settings cache was not initialized.");
  }

  const previous = cache.settings?.value ?? null;

  cache.settings = {
    expiresAt: Date.now() + 60_000,
    value: storedSettings(organizationName),
  };

  return previous;
}

function restoreOrganization(previous: AppSettings | null) {
  const cache = globalThis.__signudocSettingsCache;

  if (!cache) {
    return;
  }

  cache.settings = previous
    ? { expiresAt: Date.now() + 60_000, value: previous }
    : null;
  invalidateSettingsCache();
}

/**
 * A stand-in for seal_keys. The partial unique index
 * idx_seal_keys_single_active rejects a second row with retired_at null, so
 * retiring has to happen before the insert.
 */
function fakeSealKeys(initial: StoredSealKey[]) {
  const rows = [...initial];
  const statements: string[] = [];
  const client = {
    query: async (sql: string, params: unknown[] = []) => {
      const text = sql.replace(/\s+/g, " ").trim();

      statements.push(text);

      if (text === "BEGIN" || text === "COMMIT" || text === "ROLLBACK") {
        return { rows: [] };
      }

      if (text.includes("pg_advisory_xact_lock")) {
        return { rows: [] };
      }

      if (text.startsWith("SELECT") && text.includes("FROM seal_keys")) {
        return {
          rows: rows
            .filter((row) => row.retiredAt === null)
            .slice(0, 1)
            .map((row) => ({
              certificatePem: row.certificatePem,
              encryptedPrivateKey: row.encryptedPrivateKey,
              id: row.id,
            })),
        };
      }

      if (text.startsWith("UPDATE seal_keys")) {
        const retiredAt = params[0];

        assert.equal(typeof retiredAt, "number");

        for (const row of rows) {
          if (row.retiredAt === null) {
            row.retiredAt = retiredAt as number;
          }
        }

        return { rows: [] };
      }

      if (text.startsWith("INSERT INTO seal_keys")) {
        if (rows.some((row) => row.retiredAt === null)) {
          throw new Error(
            'duplicate key value violates unique constraint "idx_seal_keys_single_active"',
          );
        }

        const [id, certificatePem, encryptedPrivateKey, createdAt] = params as [
          string,
          string,
          string,
          number,
        ];

        rows.push({
          certificatePem,
          createdAt,
          encryptedPrivateKey,
          id,
          retiredAt: null,
        });

        return { rows: [] };
      }

      throw new Error(`Unexpected SQL: ${text}`);
    },
    release() {},
  };
  const pool = {
    connect: async () => client,
  } as unknown as DbPool;

  return { pool, rows, statements };
}

function keyPair() {
  return generateKeyPairSync("rsa", {
    modulusLength: 2048,
    privateKeyEncoding: { format: "pem", type: "pkcs8" },
    publicKeyEncoding: { format: "pem", type: "spki" },
  });
}

/** The certificate shape that production stored for a name containing ™. */
function corruptedCertificate(publicKeyPem: string, privateKeyPem: string) {
  const certificate = forge.pki.createCertificate();
  const now = new Date();
  const notAfter = new Date(now);

  notAfter.setUTCFullYear(notAfter.getUTCFullYear() + 1);
  certificate.serialNumber = "01";
  certificate.publicKey = forge.pki.publicKeyFromPem(publicKeyPem);
  certificate.validity.notBefore = now;
  certificate.validity.notAfter = notAfter;

  const organization = "Unlocked Business Intelligence™";
  const subject = [
    {
      name: "commonName",
      value: `${organization} document seal`.slice(0, 64),
    },
    { name: "organizationName", value: organization.slice(0, 64) },
  ];

  certificate.setSubject(subject);
  certificate.setIssuer(subject);
  certificate.sign(
    forge.pki.privateKeyFromPem(privateKeyPem),
    forge.md.sha256.create(),
  );

  return forge.pki.certificateToPem(certificate);
}

test("a corrupted active seal certificate is retired and replaced", async () => {
  const organization = "Unlocked Business Intelligence™";
  const previous = useOrganization(organization);
  const warnings: unknown[][] = [];
  const originalWarn = console.warn;

  console.warn = (...args: unknown[]) => {
    warnings.push(args);
  };
  resetSealIdentityCache();

  const { privateKey, publicKey } = keyPair();
  const brokenPem = corruptedCertificate(publicKey, privateKey);

  assert.throws(
    () => forge.asn1.fromDer(forge.pem.decode(brokenPem)[0]!.body),
    /Too few bytes to read ASN\.1 value/,
  );

  const stored = fakeSealKeys([
    {
      certificatePem: brokenPem,
      createdAt: 1,
      encryptedPrivateKey: encryptPrivateKey(
        privateKey,
        secretKeyFor(SEAL_KEY_CONTEXT, env),
      ),
      id: "broken-seal",
      retiredAt: null,
    },
  ]);

  try {
    const identity = await getSealIdentity({
      database: stored.pool,
      env,
    });
    const replacement = identity.certificateChainPem[0]!;

    forge.asn1.fromDer(forge.pem.decode(replacement)[0]!.body);
    assert.match(
      new X509Certificate(replacement).subject,
      /Unlocked Business Intelligence™/,
    );
    assert.notEqual(replacement, brokenPem);

    const retired = stored.rows.find((row) => row.id === "broken-seal");
    const active = stored.rows.filter((row) => row.retiredAt === null);

    assert.equal(active.length, 1);
    assert.notEqual(active[0]?.id, "broken-seal");
    assert.equal(typeof retired?.retiredAt, "number");
    assert.ok(Math.abs(retired!.retiredAt! - Date.now() / 1000) < 60);
    assert.ok(
      stored.statements.some((statement) =>
        statement.startsWith("UPDATE seal_keys"),
      ),
    );
    assert.ok(
      stored.statements.indexOf(
        stored.statements.find((statement) =>
          statement.startsWith("UPDATE seal_keys"),
        )!,
      ) <
        stored.statements.findIndex((statement) =>
          statement.startsWith("INSERT INTO seal_keys"),
        ),
    );
    assert.equal(warnings.length, 1);
    assert.match(String(warnings[0]?.[0]), /retiring it and making a new one/);
    assert.deepEqual(warnings[0]?.[1], {
      error: "Too few bytes to read ASN.1 value.",
      sealKeyId: "broken-seal",
    });
    assert.equal(
      globalThis.__signudocSealIdentity?.identity.certificateChainPem[0],
      replacement,
    );

    const cached = await getSealIdentity({ database: stored.pool, env });

    assert.equal(cached.certificateChainPem[0], replacement);
    assert.equal(stored.rows.filter((row) => row.retiredAt === null).length, 1);
  } finally {
    console.warn = originalWarn;
    resetSealIdentityCache();
    restoreOrganization(previous);
  }
});

test("a valid seal certificate that contains ™ is kept", async () => {
  const organization = "Unlocked Business Intelligence™";
  const previous = useOrganization(organization);
  const warnings: unknown[][] = [];
  const originalWarn = console.warn;

  console.warn = (...args: unknown[]) => {
    warnings.push(args);
  };
  resetSealIdentityCache();

  const { privateKey, publicKey } = keyPair();
  const generated = createSelfSignedSealIdentity({
    commonName: `${organization} document seal`,
    organization,
    privateKeyPem: privateKey,
    publicKeyPem: publicKey,
  });
  const stored = fakeSealKeys([
    {
      certificatePem: generated.certificatePem,
      createdAt: 1,
      encryptedPrivateKey: encryptPrivateKey(
        privateKey,
        secretKeyFor(SEAL_KEY_CONTEXT, env),
      ),
      id: "good-seal",
      retiredAt: null,
    },
  ]);

  try {
    const identity = await getSealIdentity({ database: stored.pool, env });

    assert.equal(identity.certificateChainPem[0], generated.certificatePem);
    assert.equal(stored.rows.length, 1);
    assert.equal(stored.rows[0]?.retiredAt, null);
    assert.equal(
      stored.statements.some((statement) =>
        statement.startsWith("INSERT INTO seal_keys"),
      ),
      false,
    );
    assert.equal(warnings.length, 0);
    assert.match(
      new X509Certificate(identity.certificateChainPem[0]!).subject,
      /Unlocked Business Intelligence™/,
    );
  } finally {
    console.warn = originalWarn;
    resetSealIdentityCache();
    restoreOrganization(previous);
  }
});
