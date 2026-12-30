// First, before anything that imports `next/headers`.
import "./isolation/nextRuntime";

import { receiveItemsForWorkspace } from "../../src/server/purchase-orders/purchaseOrderActions";
import { createTestToken } from "./apiFixtures";
import { runInRequest } from "./isolation/requestScope";
import { prisma } from "./ownerPrisma";
import { ADAPTERS } from "./purchaseOrderAdapters";
import type { Scope } from "./receiptFixtures";
import { signInAsOwner } from "./signedInOwner";

/** Receiving a delivery in the app, through REST and through MCP, so that one test runs through all (#788, #789). */

export type Receive = (orderId: string, args: Record<string, unknown>) => Promise<string | null>;

/** The three ways to receive; each answers with the error code, or null. */
export const RECEIVERS: Record<string, (scope: Scope) => Promise<{ receive: Receive; close: () => Promise<void> }>> = {
  "the app's action": async ({ workspaceId }) => {
    const cookie = await signInAsOwner(workspaceId);
    const { slug } = await prisma.workspace.findUniqueOrThrow({ where: { id: workspaceId } });
    return {
      receive: async (orderId, args) => {
        const result = await runInRequest(cookie, () =>
          receiveItemsForWorkspace({ workspaceSlug: slug, orderId, ...(args as { items: [] }) })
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
          receive: (orderId: string, args: Record<string, unknown>) =>
            api.receive(orderId, args).then(() => null, (error: Error) => error.message),
          close: api.close
        };
      }
    ])
  )
};
