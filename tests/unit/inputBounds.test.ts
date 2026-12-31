import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { z } from "zod";

import { findOversizedInput, MAX_INPUT_ENTRIES, MAX_INPUT_TEXT_LENGTH } from "../../src/server/api/inputBounds";
import { getOperationJsonSchemas, parseOperationInput, type Operation } from "../../src/server/api/operations";
import { restEndpoints } from "../../src/server/api/restEndpoints";
import { sendFeedbackOperation } from "../../src/server/feedback/feedbackOperations";
import { MCP_CALL_MAX_BYTES } from "../../src/server/mcp/requestBody";

const list = (length: number) => Array.from({ length }, (_, index) => index);
const text = (length: number) => "x".repeat(length);

describe("the size of an operation's input", () => {
  test("a list, a record and a text are taken up to their maximum", () => {
    const largest = {
      items: list(MAX_INPUT_ENTRIES),
      values: Object.fromEntries(list(MAX_INPUT_ENTRIES).map((key) => [`k${key}`, "1"])),
      notes: text(MAX_INPUT_TEXT_LENGTH)
    };

    assert.equal(findOversizedInput(largest), null);

    for (const [field, over] of Object.entries({
      items: list(MAX_INPUT_ENTRIES + 1),
      values: Object.fromEntries(list(MAX_INPUT_ENTRIES + 1).map((key) => [`k${key}`, "1"])),
      notes: text(MAX_INPUT_TEXT_LENGTH + 1)
    })) {
      assert.deepEqual(
        [findOversizedInput({ ...largest, [field]: over })?.path, findOversizedInput({ ...largest, [field]: over })?.code],
        [field, "too_big"]
      );
    }
  });

  test("the field is named wherever it is, also in a deeply nested input", () => {
    assert.equal(findOversizedInput({ items: [{}, { notes: text(MAX_INPUT_TEXT_LENGTH + 1) }] })?.path, "items.1.notes");
    assert.equal(findOversizedInput(list(MAX_INPUT_ENTRIES + 1))?.path, "");

    let nested: unknown = "end";
    for (let depth = 0; depth < 20_000; depth += 1) nested = [nested];
    assert.equal(findOversizedInput(nested), null);
  });

  test("an operation refuses it as invalid input, before its schema is read", () => {
    const operation = {
      input: z.object({ items: z.array(z.number().refine(() => assert.fail("read"))), notes: z.string().optional() })
    };
    const refused = parseOperationInput(operation, { items: list(MAX_INPUT_ENTRIES + 1) });

    assert.ok(!refused.ok);
    assert.equal(refused.error.code, "invalid-input");
    assert.deepEqual(refused.error.issues?.map(({ path, code }) => [path, code]), [["items", "too_big"]]);
  });

  test("files sent with feedback travel as one long text", () => {
    const report = (length: number) =>
      parseOperationInput(sendFeedbackOperation, {
        kind: "idea",
        message: "With a file",
        attachments: [{ name: "a.png", contentBase64: text(length) }]
      }).ok;

    assert.equal(report(8_000_000), true);
    assert.equal(report(MCP_CALL_MAX_BYTES + 1), false);
  });

  test("no schema promises more than is taken", () => {
    const check = (schema: Record<string, unknown>, operation: Operation<z.ZodType, z.ZodType>, path: string) => {
      const longest = operation.maxTextLength ?? MAX_INPUT_TEXT_LENGTH;

      assert.ok(((schema.maxLength as number | undefined) ?? 0) <= longest, `${path}: maxLength`);
      assert.ok(((schema.maxItems as number | undefined) ?? 0) <= MAX_INPUT_ENTRIES, `${path}: maxItems`);

      for (const [key, value] of Object.entries(schema)) {
        if (typeof value === "object" && value !== null) check(value as Record<string, unknown>, operation, `${path}.${key}`);
      }
    };

    for (const { operation } of restEndpoints) {
      check(getOperationJsonSchemas(operation).input as Record<string, unknown>, operation, operation.name);
    }
  });
});
