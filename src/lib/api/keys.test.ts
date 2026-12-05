import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";

import {
  API_KEY_NAME_MAX_LENGTH,
  API_KEY_PREFIX,
  formatApiKeyHint,
  generateApiKeyMaterial,
  hashApiKey,
  readApiKeyLabel,
} from "./keys.ts";

// The shape of a key, checked without a database. The round trip (store the
// hash, authenticate, revoke) is in keys.dbtest.ts.

test("a generated key is a sud_ secret, and only a hash, prefix and last four are kept", () => {
  const material = generateApiKeyMaterial();

  assert.equal(material.key.startsWith(API_KEY_PREFIX), true);
  assert.equal(material.key.length, API_KEY_PREFIX.length + 43);
  assert.equal(
    material.keyPrefix,
    material.key.slice(0, API_KEY_PREFIX.length + 6),
  );
  assert.equal(material.keyLast4, material.key.slice(-4));
  assert.equal(
    material.keyPrefix.length + material.keyLast4.length < material.key.length,
    true,
  );
  assert.equal(material.keyHash, hashApiKey(material.key));
  assert.equal(
    material.keyHash,
    createHash("sha256").update(material.key).digest("hex"),
  );
  assert.equal(material.keyHash.length, 64);
  assert.equal(material.keyHash.includes(material.key), false);
  assert.equal(
    formatApiKeyHint(material.keyPrefix, material.keyLast4),
    `${material.keyPrefix}…${material.keyLast4}`,
  );
});

test("a label is optional, and anything that is not short text is refused", () => {
  assert.deepEqual(readApiKeyLabel(null), { name: "API key", ok: true });
  assert.deepEqual(readApiKeyLabel({}), { name: "API key", ok: true });
  assert.deepEqual(readApiKeyLabel({ name: "  " }), {
    name: "API key",
    ok: true,
  });
  assert.deepEqual(readApiKeyLabel({ name: " Contracts " }), {
    name: "Contracts",
    ok: true,
  });
  assert.equal(
    readApiKeyLabel({ name: "x".repeat(API_KEY_NAME_MAX_LENGTH) }).ok,
    true,
  );
  assert.equal(
    readApiKeyLabel({ name: "x".repeat(API_KEY_NAME_MAX_LENGTH + 1) }).ok,
    false,
  );
  assert.equal(readApiKeyLabel({ name: 12 }).ok, false);
  assert.equal(readApiKeyLabel(["Contracts"]).ok, false);
});
