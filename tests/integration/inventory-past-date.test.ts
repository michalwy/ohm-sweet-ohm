// First, before anything that imports `next/headers`.
import "./isolation/nextRuntime";

import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { createInventoryEntryForWorkspace } from "../../src/server/inventory/entryActions";
import { getPartInventoryHistoryPage } from "../../src/server/inventory/entryMutations";
import { createTestToken } from "./apiFixtures";
import { runInRequest } from "./isolation/requestScope";
import { prisma } from "./ownerPrisma";
import { ADAPTERS } from "./purchaseOrderAdapters";
import { assertConsistent, order, receive, setup, stock, undo, type Scope } from "./receiptFixtures";
import { signInAsOwner } from "./signedInOwner";

/** A movement recorded by hand with a past date (#790; the owner, 2026-12-30): for the history only. */

type Move = (args: Record<string, unknown>) => Promise<string | null>;

/** The ways to record a movement; each answers with the error code, or null. */
const RECORDERS: Record<string, (scope: Scope) => Promise<{ record: Move; close: () => Promise<void> }>> = {
  "the app's action": async ({ workspaceId }) => {
    const cookie = await signInAsOwner(workspaceId);
    const { slug } = await prisma.workspace.findUniqueOrThrow({ where: { id: workspaceId } });
    return {
      record: async (args) => {
        const result = await runInRequest(cookie, () =>
          createInventoryEntryForWorkspace({
            workspaceSlug: slug,
            ...(args as Omit<Parameters<typeof createInventoryEntryForWorkspace>[0], "workspaceSlug">)
          })
        );
        return result.ok ? null : result.error;
      },
      close: async () => {}
    };
  },
  ...Object.fromEntries(
    ADAPTERS.map(([label, connect]) => [
      label,
      async ({ userId, workspaceId }: Scope) => {
        const api = await connect((await createTestToken(userId, workspaceId, { access: "read-write" })).value);
        return {
          record: (args: Record<string, unknown>) => api.move(args).then(() => null, (error: Error) => error.message),
          close: api.close
        };
      }
    ])
  )
};

const day = (n: number) => `2024-05-0${n}T10:00:00.000Z`;

/** The stock without what differs between two workspaces. */
const figures = async (scope: Scope) => {
  const { balances, ...rest } = (await stock(scope)) as { balances: Array<Record<string, unknown>> };
  return {
    ...rest,
    balances: balances
      .map(({ locationId, condition, quantity }) => [locationId === scope.a ? "A" : "B", condition, quantity].join(" "))
      .sort()
  };
};

const history = async (scope: Scope) =>
  (await getPartInventoryHistoryPage({ workspaceId: scope.workspaceId, partId: scope.partId })).items;

describe("a movement recorded by hand with a past date (#790)", () => {
  for (const [label, connect] of Object.entries(RECORDERS)) {
    test(`${label}: stock and averages change as without a date, and the history shows the day`, async () => {
      const run = async (dated: boolean) => {
        const scope = await setup("past-move");
        const { record, close } = await connect(scope);
        const movements = [
          { entryType: "RECEIPT", quantity: "4", toLocationId: scope.a, condition: "SALVAGED", unitCost: "2" },
          { entryType: "ISSUE", quantity: "1", fromLocationId: scope.a, condition: "NEW" },
          { entryType: "TRANSFER", quantity: "2", fromLocationId: scope.a, toLocationId: scope.b, condition: "NEW" },
          { entryType: "ADJUSTMENT", quantity: "3", toLocationId: scope.a, condition: "NEW", adjustmentReason: "FOUND" },
          // A change of condition.
          { entryType: "TRANSFER", quantity: "1", fromLocationId: scope.b, toLocationId: scope.b, condition: "NEW", toCondition: "USED" }
        ];
        // The first delivery is of today, so every dated movement is from before the pieces were bought.
        await receive(scope, await order(scope, "10", "3", { taxRate: "23" }), "10");
        const steps: unknown[] = [];
        for (const [index, movement] of movements.entries()) {
          // The later it is entered, the earlier it happened.
          const occurredAt = dated ? { occurredAt: day(5 - index) } : {};
          assert.equal(await record({ partId: scope.partId, ...movement, ...occurredAt }), null);
          steps.push(await figures(scope));
        }
        const second = await order(scope, "5", "6");
        const receipt = await receive(scope, second, "5");
        steps.push(await figures(scope));
        await undo(scope, second, receipt);
        steps.push(await figures(scope));
        await assertConsistent(scope);
        await close();
        const rows = (await history(scope)).filter((row) => new Date(row.occurredAt).getTime() < Date.now() - 86_400_000);
        return { steps, rows: rows.map((row) => [row.entryType, new Date(row.occurredAt).toISOString()]) };
      };
      const [withDate, without] = [await run(true), await run(false)];
      assert.deepEqual(withDate.steps, without.steps);
      assert.deepEqual(without.rows, []);
      assert.deepEqual(withDate.rows, [
        ["RECEIPT", day(5)],
        ["ISSUE", day(4)],
        ["TRANSFER", day(3)],
        ["ADJUSTMENT", day(2)],
        ["TRANSFER", day(1)]
      ]);
    });

    test(`${label}: a day in the future is refused, a day before there was stock lends none`, async () => {
      const scope = await setup("past-move-refused");
      const { record, close } = await connect(scope);
      const issue = { partId: scope.partId, entryType: "ISSUE", quantity: "5", fromLocationId: scope.a };
      const receipt = { partId: scope.partId, entryType: "RECEIPT", quantity: "5", toLocationId: scope.a };
      assert.equal(
        await record({ ...receipt, occurredAt: new Date(Date.now() + 2 * 86_400_000).toISOString() }),
        "invalid-occurred-date-in-future"
      );
      // What is there now counts, not what was there on that day.
      assert.equal(await record({ ...issue, occurredAt: day(1) }), "insufficient-stock");
      assert.deepEqual(await history(scope), []);
      assert.equal(await record(receipt), null);
      assert.equal(await record({ ...issue, occurredAt: day(1) }), null);
      await close();
    });
  }

  test("undoing a delivery goes by the order of entry, whatever day the movement carries", async () => {
    const [{ record, close }, scope] = await setup("past-move-undo").then(async (made) => [await RECORDERS.REST!(made), made] as const);
    const bought = await order(scope, "10", "3");
    const receipt = await receive(scope, bought, "10");
    assert.equal(
      await record({ partId: scope.partId, entryType: "ISSUE", quantity: "4", fromLocationId: scope.a, occurredAt: day(1) }),
      null
    );
    const refusal = await undo(scope, bought, receipt).then(() => null, (error: Error) => error.message);
    assert.ok(refusal, "pieces of the delivery are gone, although the issue is dated before it");
    await close();
  });
});
