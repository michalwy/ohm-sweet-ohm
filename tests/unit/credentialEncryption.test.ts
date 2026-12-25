import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  CredentialConfigError,
  isSealedAsConfigured,
  openCredentials,
  readCredentialKeys,
  sealCredentials
} from "../../src/server/integrations/credentialEncryption";

const FIRST = "first-throwaway-secret-of-the-unit-tests";
const SECOND = "second-throwaway-secret-of-the-unit-tests";

const keysOf = (secret?: string, other?: string) =>
  readCredentialKeys({ OSO_SUPPLIER_CREDENTIALS_SECRET: secret, OSO_SUPPLIER_CREDENTIALS_OTHER_SECRET: other });

const entered = { clientId: "client-żółw", clientSecret: "secret:with/odd+chars=" };
const place = { workspaceId: "workspace-a", provider: "DIGIKEY" as const };

describe("the settings (ADR 0053)", () => {
  test("neither is needed; empty counts as not set", () => {
    assert.deepEqual(keysOf(), { current: null, readable: [] });
    assert.deepEqual(keysOf("", "  "), { current: null, readable: [] });
  });

  test("one that is too short is refused by name and never by value", () => {
    const short = "too-short-to-be-a-secret";

    for (const [keys, setting] of [
      [() => keysOf(short), "OSO_SUPPLIER_CREDENTIALS_SECRET"],
      [() => keysOf(FIRST, short), "OSO_SUPPLIER_CREDENTIALS_OTHER_SECRET"]
    ] as const) {
      assert.throws(keys, (error: unknown) => {
        assert.ok(error instanceof CredentialConfigError);
        assert.ok(error.message.startsWith(`${setting} `), error.message);
        assert.ok(!error.message.includes(short));
        return true;
      });
    }
  });
});

describe("a workspace's credentials as they are stored (ADR 0053)", () => {
  test("without a secret they stay as entered", () => {
    const stored = sealCredentials(entered, keysOf(), place);

    assert.deepEqual(stored, entered);
    assert.deepEqual(openCredentials(stored, keysOf(), place), entered);
    assert.equal(isSealedAsConfigured(stored, keysOf()), true);
  });

  test("with one, neither half can be read in what is stored, and both come back", () => {
    const keys = keysOf(FIRST);
    const stored = sealCredentials(entered, keys, place);

    for (const value of Object.values(stored)) {
      assert.match(value, /^enc:v1:[0-9a-f]{16}:[A-Za-z0-9_-]+$/);
      const bytes = Buffer.from(value.split(":")[3], "base64url").toString("latin1");
      assert.ok(!bytes.includes("secret") && !bytes.includes("client"));
      assert.ok(!value.includes(FIRST));
    }

    assert.deepEqual(openCredentials(stored, keys, place), entered);
    assert.equal(isSealedAsConfigured(stored, keys), true);
    assert.notDeepEqual(sealCredentials(entered, keys, place), stored, "each save has a nonce of its own");
  });

  test("what was stored before the secret was set is still read", () => {
    assert.deepEqual(openCredentials(entered, keysOf(FIRST), place), entered);
    assert.equal(isSealedAsConfigured(entered, keysOf(FIRST)), false);
  });

  test("the other secret reads and never writes", () => {
    const stored = sealCredentials(entered, keysOf(FIRST), place);

    for (const keys of [keysOf(SECOND, FIRST), keysOf(undefined, FIRST)]) {
      assert.deepEqual(openCredentials(stored, keys, place), entered);
      assert.equal(isSealedAsConfigured(stored, keys), false);
    }

    assert.deepEqual(openCredentials(sealCredentials(entered, keysOf(SECOND, FIRST), place), keysOf(SECOND), place), entered);
    assert.deepEqual(sealCredentials(entered, keysOf(undefined, FIRST), place), entered);
  });

  test("another secret, or none, does not open them", () => {
    const stored = sealCredentials(entered, keysOf(FIRST), place);

    assert.equal(openCredentials(stored, keysOf(SECOND), place), null);
    assert.equal(openCredentials(stored, keysOf(), place), null);
  });

  test("they open only in their own workspace, supplier and field", () => {
    const keys = keysOf(FIRST);
    const stored = sealCredentials(entered, keys, place);

    assert.equal(openCredentials(stored, keys, { ...place, workspaceId: "workspace-b" }), null);
    assert.equal(openCredentials(stored, keys, { ...place, provider: "TME" }), null);
    assert.equal(
      openCredentials({ clientId: stored.clientSecret, clientSecret: stored.clientId }, keys, place),
      null
    );
  });

  test("a changed or damaged value does not open, and is never taken for text as entered", () => {
    const keys = keysOf(FIRST);
    const { clientId, clientSecret } = sealCredentials(entered, keys, place);
    const last = clientSecret.at(-2) === "A" ? "B" : "A";

    for (const damaged of [
      `${clientSecret.slice(0, -2)}${last}${clientSecret.at(-1)}`,
      clientSecret.slice(0, 40),
      clientSecret.replace("enc:v1", "enc:v2"),
      `${clientSecret} `,
      "enc:"
    ]) {
      assert.equal(openCredentials({ clientId, clientSecret: damaged }, keys, place), null, damaged);
      assert.equal(isSealedAsConfigured({ clientId, clientSecret: damaged }, keysOf()), false);
    }
  });
});
