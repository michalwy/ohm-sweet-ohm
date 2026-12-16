import assert from "node:assert/strict";
import { afterEach, describe, test } from "node:test";

import { z } from "zod";

import { addRecordUrls, linkedRecord, recordUrl } from "../../src/server/api/recordLinks";
import { buildSchema, buildSummarySchema } from "../../src/server/builds/buildOperations";
import { locationSchema } from "../../src/server/inventory/locationOperations";
import { partSchema } from "../../src/server/parts/partOperations";
import {
  purchaseOrderSchema,
  purchaseOrderSummarySchema
} from "../../src/server/purchase-orders/purchaseOrderOperations";
import {
  shoppingListSchema,
  shoppingListSummarySchema
} from "../../src/server/shopping-lists/shoppingListOperations";

/** Links from results to the record in the app (#354). Addresses use a placeholder origin. */

const originalUrl = process.env.BETTER_AUTH_URL;

afterEach(() => {
  if (originalUrl === undefined) {
    delete process.env.BETTER_AUTH_URL;
  } else {
    process.env.BETTER_AUTH_URL = originalUrl;
  }
});

describe("record links", () => {
  test("every covered record type has an address the app opens", () => {
    process.env.BETTER_AUTH_URL = "https://oso.example/";

    const cases = [
      ["part", "parts?selectedPartId=r1&pinnedId=r1"],
      ["purchase-order", "purchase-orders?selectedOrderId=r1&pinnedId=r1"],
      ["shopping-list", "shopping-lists?selectedListId=r1&pinnedId=r1"],
      ["build", "builds?selectedBuildId=r1&pinnedId=r1"],
      ["location", "locations?selectedLocationId=r1"]
    ] as const;

    for (const [kind, tail] of cases) {
      assert.equal(recordUrl(kind, "my-bench", "r1"), `https://oso.example/w/my-bench/${tail}`);
    }
  });

  test("follows the configured public URL", () => {
    process.env.BETTER_AUTH_URL = "https://other.example/base/";

    assert.equal(
      recordUrl("part", "ws", "p 1"),
      "https://other.example/base/w/ws/parts?selectedPartId=p%201&pinnedId=p%201"
    );
  });

  test("adds url to records in lists, nested results and optional fields only", () => {
    process.env.BETTER_AUTH_URL = "https://oso.example";

    const item = linkedRecord("part", z.object({ id: z.string() }));
    const schema = z.object({
      items: z.array(item),
      nested: z.object({ list: linkedRecord("shopping-list", z.object({ id: z.string() })) }),
      plain: z.object({ id: z.string() }),
      missing: item.optional()
    });

    const result = addRecordUrls(
      schema,
      { items: [{ id: "a" }], nested: { list: { id: "b" } }, plain: { id: "c" } },
      "ws"
    ) as {
      items: { url: string }[];
      nested: { list: { url: string } };
      plain: object;
    };

    assert.equal(result.items[0].url, "https://oso.example/w/ws/parts?selectedPartId=a&pinnedId=a");
    assert.match(result.nested.list.url, /\/w\/ws\/shopping-lists\?selectedListId=b/);
    assert.equal("url" in result.plain, false);
    assert.equal("missing" in result, false);
  });

  test("the part, purchase order, shopping list, build and location schemas carry url", () => {
    for (const schema of [
      partSchema,
      purchaseOrderSchema,
      purchaseOrderSummarySchema,
      shoppingListSchema,
      shoppingListSummarySchema,
      buildSchema,
      buildSummarySchema,
      locationSchema
    ]) {
      assert.ok("url" in schema.shape);
      const result = addRecordUrls(schema, { id: "x" }, "ws") as { url?: string };
      assert.match(result.url ?? "", /^http.*\/w\/ws\/.+x/);
    }
  });
});
