// Before any module that loads Next.js: server actions need its request scope (isolation/requestScope.ts).
import "./isolation/nextRuntime";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, beforeEach, describe, test } from "node:test";

import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

import { POST as mcpPost } from "../../src/app/api/mcp/route";
import { POST as restCreateDesign } from "../../src/app/api/v1/designs/route";
import { auth } from "../../src/server/auth/auth";
import { workspaceDb } from "../../src/server/db/prisma";
import { submitFeedback } from "../../src/server/feedback/feedbackReports";
import { WORKSPACE_ARGUMENT, WORKSPACE_HEADER } from "../../src/server/mcp/workspaceArgument";
import {
  acceptOwnInvitation,
  claimInvitationForSignUp,
  completeInvitationSignUp
} from "../../src/server/members/workspaceInvitations";
import { createPartForActor } from "../../src/server/parts/partMutations";
import { flushTelemetry, reportError } from "../../src/server/telemetry/telemetry";
import { countsUse, getUsageCounting } from "../../src/server/telemetry/usage";
import { setWorkspaceUsageCounting } from "../../src/server/workspaces/actions";
import { createWorkspaceWithPreset } from "../../src/server/workspaces/workspaceLifecycle";
import { bearer, uniqueSuffix } from "./apiFixtures";
import { createIsolationSide, oauthEndpoints, runAs, type IsolationSide } from "./isolation/fixture";
import { runInRequest } from "./isolation/requestScope";
import { prisma } from "./ownerPrisma";

/**
 * Counted use (#659, ADR 0054) with a small server in place of the configured address: what each counted
 * act sends, that nothing is sent for what was refused, and that a workspace's switch stops it at once.
 * `usage-coverage.test.ts` has the list of what is counted, `tests/unit/telemetryOff.test.ts` the proof that
 * an installation without the settings sends nothing.
 */

type Sent = { event: string; distinct_id: string; uuid: string; timestamp: string; properties: Record<string, unknown> };

const KEY = "a-key-for-the-tests-of-counted-use-0123456789";

let server: Server;
let texts: string[] = [];
let side: IsolationSide;

let ids: IsolationSide["ids"];

before(async () => {
  process.env.OSO_FEEDBACK_ENABLED = "1";
  server = createServer((request, response) => {
    const chunks: Buffer[] = [];

    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      texts.push(Buffer.concat(chunks).toString());
      response.end("{}");
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  side = await createIsolationSide("usage");
  ids = side.ids;
});

after(async () => {
  server.closeAllConnections();
  server.close();
  await once(server, "close");
});

beforeEach(() => configure("all"));

function configure(mode: string | null) {
  delete process.env.OSO_TELEMETRY;
  if (mode !== null) process.env.OSO_TELEMETRY = mode;
  process.env.OSO_TELEMETRY_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  process.env.OSO_TELEMETRY_TOKEN = "token-of-the-project";
  process.env.OSO_TELEMETRY_UNIT = "workshop";
  process.env.OSO_TELEMETRY_KEY = KEY;
}

/** What was sent while `act` ran. */
async function sentBy(act: () => Promise<unknown>): Promise<Sent[]> {
  await flushTelemetry(5_000);
  texts = [];
  await act();
  await flushTelemetry(5_000);

  return texts.flatMap((text) => (JSON.parse(text) as { batch: Sent[] }).batch);
}

const words = (sent: Sent[]) => sent.map(({ event }) => event).sort();

const run = <T = Record<string, unknown>>(name: string, input: Record<string, unknown>) =>
  runAs<T>(side.actor, name, input);

async function anOrder() {
  const order = await run<{ id: string }>("create_purchase_order", { supplierId: ids.supplierId });
  const { itemId } = await run<{ itemId: string }>("add_purchase_order_item", {
    orderId: order.id,
    partId: ids.part2Id,
    quantity: "2",
    unitPrice: "1"
  });

  return { orderId: order.id, itemId };
}

async function aStartableBuild() {
  await run("create_inventory_entry", {
    partId: ids.partId,
    entryType: "RECEIPT",
    quantity: "5",
    toLocationId: ids.locationId
  });

  const build = await run<{ id: string; lines: { id: string }[] }>("create_build", {
    designRevisionId: ids.revisionId,
    targetQuantity: 1,
    outputLocationId: ids.location2Id
  });

  await run("set_build_line_allocations", {
    buildId: build.id,
    lineId: build.lines[0].id,
    entries: [{ partId: ids.partId, sourceLocationId: ids.locationId, quantity: 2 }]
  });

  return build.id;
}

async function aPerson(name: string) {
  return prisma.user.create({
    data: { name, email: `${name}-${uniqueSuffix()}@example.test`, emailVerified: true },
    select: { id: true, email: true }
  });
}

async function signedUp() {
  const email = `use-${uniqueSuffix()}@example.test`;
  const password = "correct horse battery staple";
  const { user } = await auth.api.signUpEmail({ body: { name: "A person", email, password } });
  const signedIn = await auth.api.signInEmail({ body: { email, password }, returnHeaders: true });

  return { user, cookie: (signedIn.headers.get("set-cookie") ?? "").split(";")[0] };
}

const invite = (email: string) =>
  run<{ invitation: { id: string }; url: string }>("invite_workspace_member", { email, roles: ["reader"] });

const aPart = () => ({
  catalogNumber: `USE-${uniqueSuffix()}`,
  manufacturerName: "A maker",
  unitId: ids.unitId,
  primaryCategoryId: ids.categoryId
});

/** A part with ten pieces in the second location, all in one condition. */
async function aStockedPart() {
  const { id: partId } = await run<{ id: string }>("create_part", aPart());
  const receipt = { partId, entryType: "RECEIPT", quantity: "10", toLocationId: ids.location2Id };

  await run("create_inventory_entry", receipt);
  return { partId, receipt };
}

describe("counted use (#659)", () => {
  test("an event says what was done and where, and nothing about whom or what", async () => {
    const name = `Secret board ${uniqueSuffix()}`;
    const [event, ...more] = await sentBy(() => run("create_design", { name }));

    assert.deepEqual(more, []);
    assert.deepEqual(Object.keys(event).sort(), ["distinct_id", "event", "properties", "timestamp", "uuid"]);
    assert.equal(event.event, "design_created");
    assert.deepEqual(event.properties, {
      surface: "app",
      unit: "workshop",
      release: "dev",
      service: "app",
      $process_person_profile: false,
      $geoip_disable: true,
      $ip: null
    });
    assert.match(event.distinct_id, /^[\w-]{32}$/);

    for (const value of [name, ids.workspaceId, ids.workspaceSlug, ids.userId, ids.userEmail, side.marker, KEY]) {
      assert.ok(!texts.join().includes(value), value);
    }

    const [another] = await sentBy(() => run("create_design", { name: `${name} 2` }));

    assert.equal(another.distinct_id, event.distinct_id, "the workspace keeps its code");
    assert.notEqual(another.uuid, event.uuid);
  });

  test("each counted act sends its event once", async () => {
    const { partId } = await aStockedPart();

    assert.deepEqual(words(await sentBy(() => run("create_workspace", { name: `W ${uniqueSuffix()}`, primaryCurrency: "EUR" }))), [
      "workspace_created"
    ]);
    assert.deepEqual(words(await sentBy(() => run("post_stock_take", {
      id: ids.location2Id,
      counts: [{ partId, countedQuantity: "9" }]
    }))), ["stock_take_posted"]);
    assert.deepEqual(words(await sentBy(() => run("convert_shopping_list_to_purchase_order", {
      listId: ids.listId,
      itemIds: [ids.listItemId],
      supplierId: ids.supplierId
    }))), ["shopping_list_converted"]);
    assert.deepEqual(words(await sentBy(() => run("send_feedback", { kind: "idea", message: "More drawers" }))), [
      "feedback_sent"
    ]);
  });

  test("a workspace made with demo data counts as one act, not as the use of what is in it", async () => {
    const { user } = await signedUp();

    assert.deepEqual(
      words(
        await sentBy(() =>
          createWorkspaceWithPreset({
            userId: user.id,
            name: `Demo ${uniqueSuffix()}`,
            primaryCurrency: "EUR",
            preset: "parts-and-orders"
          })
        )
      ),
      ["workspace_created"]
    );
  });

  test("a part says from whose data it was made, and a batch counts each", async () => {
    const source = (sent: Sent[]) => sent.map((one) => [one.event, one.properties.source]);

    assert.deepEqual(source(await sentBy(() => run("create_part", aPart()))), [["part_created", "by_hand"]]);
    assert.deepEqual(source(await sentBy(() => run("create_parts", { items: [aPart(), aPart()] }))), [
      ["part_created", "by_hand"],
      ["part_created", "by_hand"]
    ]);
    assert.deepEqual(
      source(
        await sentBy(() =>
          run("create_part", {
            ...aPart(),
            supplierMatching: {
              provider: "tme",
              sourceCategoryKey: "a category",
              sourceManufacturerKey: "a maker",
              targetCategoryId: ids.categoryId,
              attributeMappings: [],
              valueMappings: []
            }
          })
        )
      ),
      [["part_created", "tme"]]
    );
    // What `create_part_from_supplier` passes on, without asking a supplier.
    assert.deepEqual(
      source(
        await sentBy(() =>
          createPartForActor(side.actor, {
            ...aPart(),
            description: null,
            secondaryCategoryId: null,
            defaultLocationId: null,
            attributeValues: { values: new Map(), mode: "patch" },
            supplier: "digikey"
          })
        )
      ),
      [["part_created", "digikey"]]
    );
  });

  test("stock is counted when it is put in by hand, and not for a move, a repeat or a preview", async () => {
    const { partId, receipt } = await aStockedPart();
    const requestId = `use-${uniqueSuffix()}`;

    assert.deepEqual(words(await sentBy(() => run("create_inventory_entry", { ...receipt, requestId }))), ["stock_added"]);
    assert.deepEqual(words(await sentBy(() => run("create_inventory_entry", { ...receipt, requestId }))), []);
    assert.deepEqual(
      words(
        await sentBy(() =>
          run("create_inventory_entry", {
            partId,
            entryType: "TRANSFER",
            quantity: "1",
            fromLocationId: ids.location2Id,
            toLocationId: ids.locationId
          })
        )
      ),
      []
    );
    assert.deepEqual(
      words(
        await sentBy(() =>
          run("post_stock_take", {
            id: ids.location2Id,
            counts: [{ partId, countedQuantity: "3" }],
            previewOnly: true
          })
        )
      ),
      []
    );
  });

  test("an order is counted when it is placed and at each delivery, once for a repeated request", async () => {
    const { orderId, itemId } = await anOrder();

    assert.deepEqual(words(await sentBy(() => run("mark_purchase_order_ordered", { orderId }))), ["order_placed"]);

    const receive = {
      orderId,
      items: [{ itemId, quantity: "1", locationId: ids.location2Id }],
      requestId: `use-${uniqueSuffix()}`
    };
    const first = await sentBy(() => run("receive_purchase_order_items", receive));

    // A delivery puts stock in too: it is one act, so one event.
    assert.deepEqual(words(first), ["order_received"]);
    assert.deepEqual(words(await sentBy(() => run("receive_purchase_order_items", receive))), []);

    const [second] = await sentBy(() =>
      run("receive_purchase_order_items", { ...receive, requestId: `use-${uniqueSuffix()}` })
    );

    assert.equal(second.event, "order_received");
    assert.notEqual(second.uuid, first[0].uuid);
  });

  test("a build is counted when it is started and when it is completed, by whichever step does it", async () => {
    const buildId = await aStartableBuild();

    assert.deepEqual(words(await sentBy(() => run("start_build", { buildId }))), ["build_started"]);

    const sent = await sentBy(async () => {
      await run("assemble_build_unit", { buildId, unitIndex: 1 });

      const { state } = await run<{ state: string }>("get_build", { buildId });

      if (state !== "COMPLETED") await run("receive_build_units", { buildId });
    });

    assert.deepEqual(words(sent), ["build_closed"]);

    // The fixture's own build has one unit left: ended early, it is completed too.
    assert.deepEqual(words(await sentBy(() => run("close_build", { buildId: ids.startedBuildId }))), ["build_closed"]);
  });

  test("a person is counted as invited, and as joined when they accept or sign up", async () => {
    const [accepting, signingUp] = await Promise.all([aPerson("accepting"), aPerson("signing-up")]);
    let invitationId = "";
    let url = "";

    assert.deepEqual(
      words(
        await sentBy(async () => {
          invitationId = (await invite(accepting.email)).invitation.id;
        })
      ),
      ["invitation_created"]
    );

    const [joined] = await sentBy(() => acceptOwnInvitation(accepting.id, invitationId));

    assert.equal(joined.event, "member_joined");
    assert.ok(!texts.join().includes(accepting.id) && !texts.join().includes(accepting.email));

    await sentBy(async () => {
      ({ url } = await invite(signingUp.email));
    });

    const token = new URL(url, "http://localhost").pathname.split("/").at(-1) ?? "";
    const claim = await claimInvitationForSignUp(token);

    assert.ok(claim, url);
    assert.deepEqual(words(await sentBy(() => completeInvitationSignUp(claim, signingUp.id))), ["member_joined"]);
  });

  test("feedback from outside every workspace stands under the installation", async () => {
    const [event] = await sentBy(() => submitFeedback({ userId: null, clientKey: uniqueSuffix(), submission: { kind: "idea", message: "From sign-in" } }));

    assert.equal(event.event, "feedback_sent");
    assert.equal(event.distinct_id, "workshop");
  });

  test("what is refused or fails is not counted", async () => {
    const taken = aPart();

    await run("create_part", taken);
    assert.deepEqual(
      words(
        await sentBy(async () => {
          await assert.rejects(run("create_part", taken), /"status":409/);
          await assert.rejects(run("start_build", { buildId: randomUUID() }), /not-found/);
          await assert.rejects(run("mark_purchase_order_ordered", { orderId: ids.receivedOrderId }), /"status":409/);
          await assert.rejects(
            run("convert_shopping_list_to_purchase_order", {
              listId: ids.listId,
              itemIds: [randomUUID()],
              supplierId: ids.supplierId
            }),
            /not-found|no-items/
          );
        })
      ),
      []
    );
  });

  test("it says by which address it was done", async () => {
    const client = new Client({ name: "oso-usage-test", version: "1.0.0" });

    await client.connect(
      new StreamableHTTPClientTransport(new URL(oauthEndpoints.resource), {
        requestInit: { headers: bearer(side.apiToken) },
        fetch: async (input, init) => mcpPost(new Request(input, init))
      })
    );

    const [byMcp] = await sentBy(() =>
      client.callTool({
        name: "create_design",
        arguments: { name: `MCP ${uniqueSuffix()}`, [WORKSPACE_ARGUMENT]: ids.workspaceSlug }
      })
    );

    await client.close();

    const [byApi] = await sentBy(() =>
      restCreateDesign(
        new Request("http://localhost/api/v1/designs", {
          method: "POST",
          headers: {
            ...(bearer(side.apiToken) as Record<string, string>),
            [WORKSPACE_HEADER]: ids.workspaceSlug,
            "content-type": "application/json"
          },
          body: JSON.stringify({ name: `API ${uniqueSuffix()}` })
        }),
        { params: Promise.resolve({}) }
      )
    );

    assert.equal(byMcp.properties.surface, "mcp");
    assert.equal(byApi.properties.surface, "api");
  });
});

describe("a workspace's switch (#659)", () => {
  const set = (cookie: string, slug: string, isOn: boolean) =>
    runInRequest(cookie, () => setWorkspaceUsageCounting(slug, isOn));

  test("is on at the start, stops new events at once, and touches no other workspace", async () => {
    assert.deepEqual(await getUsageCounting(ids.workspaceId), { isOn: true });

    const other = await run<{ id: string }>("create_workspace", { name: `Other ${uniqueSuffix()}`, primaryCurrency: "EUR" });

    assert.deepEqual(await set(side.sessionCookie, ids.workspaceSlug, false), { ok: true });
    assert.deepEqual(await getUsageCounting(ids.workspaceId), { isOn: false });
    assert.deepEqual(await getUsageCounting(other.id), { isOn: true });
    assert.deepEqual(words(await sentBy(() => run("create_design", { name: `Off ${uniqueSuffix()}` }))), []);

    // Errors are not its matter: the page says so.
    assert.deepEqual(words(await sentBy(async () => reportError(new Error("broke")))), ["$exception"]);

    assert.deepEqual(await set(side.sessionCookie, ids.workspaceSlug, true), { ok: true });
    assert.deepEqual(words(await sentBy(() => run("create_design", { name: `On ${uniqueSuffix()}` }))), ["design_created"]);
  });

  test("is the workspace administrators' own", async () => {
    const stranger = await signedUp();

    assert.deepEqual(await set(stranger.cookie, ids.workspaceSlug, false), {
      ok: false,
      error: "workspace-permission-denied"
    });

    const reader = await prisma.role.findFirstOrThrow({
      where: { workspaceId: ids.workspaceId, name: "reader" },
      select: { id: true }
    });

    await prisma.workspaceMember.create({
      data: { userId: stranger.user.id, workspaceId: ids.workspaceId, roles: { create: { roleId: reader.id } } }
    });
    assert.deepEqual(await set(stranger.cookie, ids.workspaceSlug, false), {
      ok: false,
      error: "workspace-permission-denied"
    });
    assert.deepEqual(await getUsageCounting(ids.workspaceId), { isOn: true });
  });

  test("is not there, and nothing is counted, where the installation does not count", async () => {
    for (const mode of [null, "off", "errors"]) {
      configure(mode);
      assert.equal(countsUse(), false);
      assert.equal(await getUsageCounting(ids.workspaceId), null);
      assert.deepEqual(await set(side.sessionCookie, ids.workspaceSlug, false), { ok: false, error: "use-not-counted" });
      assert.deepEqual(words(await sentBy(() => run("create_design", { name: `${mode} ${uniqueSuffix()}` }))), []);
    }

    const { isUsageCounted } = await workspaceDb(ids.workspaceId).workspace.findUniqueOrThrow({
      where: { id: ids.workspaceId },
      select: { isUsageCounted: true }
    });

    assert.equal(isUsageCounted, true, "the refused calls changed nothing");
  });
});
