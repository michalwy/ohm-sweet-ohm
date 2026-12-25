import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { after, afterEach, before, beforeEach, describe, test } from "node:test";

import { createApiTestWorkspace } from "./apiFixtures";
import { prisma } from "./ownerPrisma";
import {
  type CredentialProvider,
  openCredentials,
  readCredentialKeys,
  type SupplierCredentials
} from "../../src/server/integrations/credentialEncryption";
import {
  getWorkspaceDigiKeyIntegration,
  searchDigiKeyParts,
  upsertWorkspaceDigiKeyIntegration
} from "../../src/server/integrations/digikey";
import { getWorkspaceSupplierIntegrationStatus } from "../../src/server/integrations/providerSettings";
import { rewriteStoredCredentials } from "../../src/server/integrations/rewriteStoredCredentials";
import { readSupplierCredentials } from "../../src/server/integrations/supplierCredentials";
import {
  getWorkspaceTmeIntegration,
  searchTmeParts,
  upsertWorkspaceTmeIntegration
} from "../../src/server/integrations/tme";

/**
 * Supplier credentials at rest (#715, ADR 0052). In the serial suites because the rewrite goes through
 * every workspace of the database: next to it, another file's credentials would stop being readable.
 */

const FIRST = "first-throwaway-secret-of-the-integration-tests";
const SECOND = "second-throwaway-secret-of-the-integration-tests";

const digikey = { clientId: "digikey-client-as-entered", clientSecret: "digikey-secret-as-entered" };
const tme = { clientId: "tme-token-as-entered", clientSecret: "tme-secret-as-entered" };

const realFetch = globalThis.fetch;
const realError = console.error;
let logged: string[] = [];
let workspaceId = "";
let otherWorkspaceId = "";

function configure(secret?: string, other?: string) {
  for (const [name, value] of [
    ["OSO_SUPPLIER_CREDENTIALS_SECRET", secret],
    ["OSO_SUPPLIER_CREDENTIALS_OTHER_SECRET", other]
  ] as const) {
    if (value) process.env[name] = value;
    else delete process.env[name];
  }
}

/** The row as a copy or a backup of the database holds it, and as a release before the setting reads it. */
async function row(provider: CredentialProvider, id = workspaceId) {
  const args = { where: { workspaceId: id } };
  return provider === "DIGIKEY"
    ? prisma.workspaceDigiKeyIntegration.findUniqueOrThrow(args)
    : prisma.workspaceTmeIntegration.findUniqueOrThrow(args);
}

async function assertStoredAsEntered() {
  for (const [provider, credentials] of [["DIGIKEY", digikey], ["TME", tme]] as const) {
    const { clientId, clientSecret } = await row(provider);
    assert.deepEqual({ clientId, clientSecret }, credentials);
  }
}

async function assertStoredUnder(secret: string, expected: Record<CredentialProvider, SupplierCredentials>) {
  const keys = readCredentialKeys({ OSO_SUPPLIER_CREDENTIALS_SECRET: secret });

  for (const provider of ["DIGIKEY", "TME"] as const) {
    const stored = await row(provider);
    assert.ok(!JSON.stringify(stored).includes("as-entered"), "neither half is in the row");
    assert.deepEqual(openCredentials(stored, keys, { workspaceId, provider }), expected[provider]);
  }
}

async function assertAppReads(expectedDigikey: SupplierCredentials = digikey, expectedTme: SupplierCredentials = tme) {
  assert.deepEqual(await getWorkspaceDigiKeyIntegration(workspaceId), expectedDigikey);
  assert.deepEqual(await getWorkspaceTmeIntegration(workspaceId), expectedTme);
}

before(async () => {
  workspaceId = (await createApiTestWorkspace("credentials")).workspace.id;
  otherWorkspaceId = (await createApiTestWorkspace("credentials-other")).workspace.id;
});

beforeEach(async () => {
  configure();
  logged = [];
  console.error = (...args: unknown[]) => void logged.push(args.map(String).join(" "));
  await upsertWorkspaceDigiKeyIntegration({ workspaceId, ...digikey });
  await upsertWorkspaceTmeIntegration({ workspaceId, ...tme });
  await upsertWorkspaceDigiKeyIntegration({ workspaceId: otherWorkspaceId, ...digikey });
});

afterEach(async () => {
  globalThis.fetch = realFetch;
  console.error = realError;
  // Every workspace of the database back to what the other suites expect.
  configure(undefined, FIRST);
  await rewriteStoredCredentials();
  configure();
});

after(async () => {
  await prisma.$disconnect();
});

describe("without the secret", () => {
  test("credentials are stored and read as entered", async () => {
    await assertStoredAsEntered();
    await assertAppReads();
  });

  test("the step changes nothing at all", async () => {
    const before = [await row("DIGIKEY"), await row("TME"), await row("DIGIKEY", otherWorkspaceId)];
    const result = await rewriteStoredCredentials();

    assert.equal(result.encrypted, false);
    assert.equal(result.rewritten, 0);
    assert.equal(result.unreadable, 0);
    assert.deepEqual([await row("DIGIKEY"), await row("TME"), await row("DIGIKEY", otherWorkspaceId)], before);
  });
});

describe("with the secret", () => {
  test("what is saved is encrypted, and what was stored as entered is still read", async () => {
    configure(FIRST);
    await assertAppReads();

    await upsertWorkspaceDigiKeyIntegration({ workspaceId, ...digikey });
    await upsertWorkspaceTmeIntegration({ workspaceId, ...tme });

    await assertStoredUnder(FIRST, { DIGIKEY: digikey, TME: tme });
    await assertAppReads();
    assert.deepEqual(await getWorkspaceSupplierIntegrationStatus(workspaceId), {
      activeProvider: null,
      digikey: true,
      tme: true
    });
  });

  test("a supplier gets the same requests as before", async () => {
    const requests: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      requests.push(
        JSON.stringify([String(input), init?.method, Object.fromEntries(new Headers(init?.headers)), String(init?.body ?? "")])
      );
      const isToken = String(input).includes("token");
      return Response.json(isToken ? { access_token: "supplier-token" } : { Products: [], status: "OK", data: {} });
    }) as typeof fetch;

    const ask = async () => {
      requests.length = 0;
      await searchDigiKeyParts({ workspaceId, query: "NE555P" });
      await searchTmeParts({ workspaceId, query: "NE555P" });
      return [...requests];
    };

    const asEntered = await ask();
    configure(FIRST);
    await rewriteStoredCredentials();
    await assertStoredUnder(FIRST, { DIGIKEY: digikey, TME: tme });

    assert.ok(asEntered.length >= 4, "a token and a search at each supplier");
    assert.ok(asEntered.some((request) => request.includes(digikey.clientSecret)));
    assert.deepEqual(await ask(), asEntered);
  });

  test("credentials copied into another workspace do not open there", async () => {
    configure(FIRST);
    await upsertWorkspaceTmeIntegration({ workspaceId, ...tme });
    const { clientId, clientSecret } = await row("TME");
    await prisma.workspaceTmeIntegration.create({ data: { workspaceId: otherWorkspaceId, clientId, clientSecret } });

    try {
      assert.equal(await getWorkspaceTmeIntegration(otherWorkspaceId), null);
    } finally {
      await prisma.workspaceTmeIntegration.delete({ where: { workspaceId: otherWorkspaceId } });
    }
  });
});

describe("the step", () => {
  test("encrypts what is stored, in every workspace, and a second run changes nothing", async () => {
    const { updatedAt } = await row("TME");
    configure(FIRST);
    const first = await rewriteStoredCredentials();

    assert.equal(first.encrypted, true);
    assert.ok(first.rewritten >= 3);
    assert.equal(first.unreadable, 0);
    await assertStoredUnder(FIRST, { DIGIKEY: digikey, TME: tme });
    assert.ok((await row("DIGIKEY", otherWorkspaceId)).clientId.startsWith("enc:v1:"));
    assert.deepEqual((await row("TME")).updatedAt, updatedAt, "nobody changed the credentials");
    await assertAppReads();

    const stored = await row("DIGIKEY");
    const second = await rewriteStoredCredentials();

    assert.equal(second.rewritten, 0);
    assert.equal(second.unchanged, first.rewritten + first.unchanged);
    assert.deepEqual(await row("DIGIKEY"), stored);
  });

  test("turning on, replacing and turning off leave no moment in which a running copy cannot read", async () => {
    // Each line: what the copies that still run have, then what the step and the new copies have.
    const steps: Array<{ running: [string?, string?]; next: [string?, string?] }> = [
      { running: [], next: [undefined, FIRST] },
      { running: [undefined, FIRST], next: [FIRST] },
      { running: [FIRST], next: [FIRST, SECOND] },
      { running: [FIRST, SECOND], next: [SECOND, FIRST] },
      { running: [SECOND, FIRST], next: [SECOND] },
      { running: [SECOND], next: [undefined, SECOND] }
    ];

    for (const { running, next } of steps) {
      configure(...next);
      await rewriteStoredCredentials();
      await assertAppReads();
      configure(...running);
      await assertAppReads();
    }

    await assertStoredAsEntered();
    assert.deepEqual(logged, []);
  });

  test("cut off half way, it leaves every row readable, and the next run finishes", async () => {
    await prisma.$executeRawUnsafe(`
      CREATE FUNCTION cut_off_rewrite() RETURNS trigger LANGUAGE plpgsql AS
      $$ BEGIN RAISE EXCEPTION 'cut off'; END $$`);
    await prisma.$executeRawUnsafe(`
      CREATE TRIGGER cut_off_rewrite BEFORE UPDATE ON "WorkspaceTmeIntegration"
      FOR EACH ROW WHEN (OLD."workspaceId" = '${workspaceId}') EXECUTE FUNCTION cut_off_rewrite()`);
    configure(FIRST);

    try {
      await assert.rejects(rewriteStoredCredentials(), /cut off/);
      assert.ok((await row("DIGIKEY")).clientSecret.startsWith("enc:v1:"), "DigiKey's were done before");
      assert.equal((await row("TME")).clientSecret, tme.clientSecret, "TME's were not");
      await assertAppReads();
    } finally {
      await prisma.$executeRawUnsafe(`DROP FUNCTION cut_off_rewrite() CASCADE`);
    }

    await rewriteStoredCredentials();
    await assertStoredUnder(FIRST, { DIGIKEY: digikey, TME: tme });
  });

  test("what somebody saves while it runs wins, and is encrypted too", async () => {
    const newer = { clientId: "newer-client-as-entered", clientSecret: "newer-secret-as-entered" };
    configure(FIRST);
    let rewriting: ReturnType<typeof rewriteStoredCredentials> | undefined;

    // A copy that writes as entered holds the row; the step has read the old one and waits for it.
    await prisma.$transaction(async (tx) => {
      await tx.workspaceDigiKeyIntegration.update({ where: { workspaceId }, data: newer });
      rewriting = rewriteStoredCredentials();

      for (let waiting = 0; waiting === 0; ) {
        const [{ count }] = await prisma.$queryRaw<Array<{ count: bigint }>>`
          SELECT count(*) FROM pg_stat_activity
          WHERE datname = current_database() AND wait_event_type = 'Lock' AND query LIKE 'UPDATE%WorkspaceDigiKeyIntegration%'`;
        waiting = Number(count);
      }
    });

    assert.equal((await rewriting)?.skipped, 0);
    await assertStoredUnder(FIRST, { DIGIKEY: newer, TME: tme });
  });

  test("a row made with a lost secret is left alone and asks for its credentials again", async () => {
    configure(FIRST);
    await rewriteStoredCredentials();
    const stored = await row("DIGIKEY");
    configure(SECOND);
    const result = await rewriteStoredCredentials();

    assert.ok(result.unreadable >= 2);
    assert.deepEqual(await row("DIGIKEY"), stored);
    assert.deepEqual(await readSupplierCredentials(workspaceId, "DIGIKEY"), { credentials: null, unreadable: true });
    assert.deepEqual(await searchDigiKeyParts({ workspaceId, query: "NE555P" }), { ok: false, error: "missing-credentials" });
    assert.equal((await getWorkspaceSupplierIntegrationStatus(workspaceId)).digikey, false);
    assert.ok(logged.length > 0 && logged.every((line) => line.includes("supplier-credentials-unreadable")));

    await upsertWorkspaceDigiKeyIntegration({ workspaceId, ...digikey });
    assert.deepEqual(await getWorkspaceDigiKeyIntegration(workspaceId), digikey);

    configure(FIRST, SECOND);
    await rewriteStoredCredentials();
    await assertStoredUnder(FIRST, { DIGIKEY: digikey, TME: tme });
  });
});

describe("the command of `pnpm migrate`", () => {
  function runStep(env: Record<string, string>) {
    const { status, stdout, stderr } = spawnSync(
      process.execPath,
      ["node_modules/tsx/dist/cli.mjs", "--tsconfig", "scripts/tsconfig.json", "scripts/supplier-credentials.ts"],
      { env: { ...process.env, ...env }, encoding: "utf8" }
    );
    return { status, output: `${stdout}${stderr}` };
  }

  test("is the last one, says what it did in counts, and prints no credential", async () => {
    const { scripts } = (await import("../../package.json", { with: { type: "json" } })).default;
    assert.ok(scripts.migrate.endsWith("scripts/supplier-credentials.ts"));

    const nothing = runStep({});
    assert.equal(nothing.status, 0, nothing.output);
    assert.match(nothing.output, /"supplier-credentials-ready","encrypted":false,"unchanged":\d+,"rewritten":0/);
    await assertStoredAsEntered();

    const { status, output } = runStep({ OSO_SUPPLIER_CREDENTIALS_SECRET: FIRST });
    assert.equal(status, 0, output);
    assert.match(output, /"supplier-credentials-ready","encrypted":true/);
    assert.ok(!output.includes("as-entered") && !output.includes(FIRST) && !output.includes(workspaceId));
    await assertStoredUnder(FIRST, { DIGIKEY: digikey, TME: tme });
  });

  test("stops at a secret that is too short, before it changes anything", async () => {
    const { status, output } = runStep({ OSO_SUPPLIER_CREDENTIALS_SECRET: "short-secret" });

    assert.equal(status, 1);
    assert.match(output, /OSO_SUPPLIER_CREDENTIALS_SECRET must be at least 32 characters/);
    assert.ok(!output.includes("short-secret"));
    await assertStoredAsEntered();
  });
});
