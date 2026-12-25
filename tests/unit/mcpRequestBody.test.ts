import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { createConcurrencyGate } from "../../src/server/feedback/feedbackAttachmentPolicy";
import {
  MCP_CALL_MAX_BYTES,
  MCP_LARGE_CALL_BYTES,
  mcpCallRefused,
  readMcpCall
} from "../../src/server/mcp/requestBody";

const MB = 1024 * 1024;

/** A call of `size` bytes in 1 MiB pieces; `pulled` counts the pieces that were asked for. */
function call(size: number, { announce = true }: { announce?: boolean } = {}) {
  const state = { pulled: 0 };
  let left = size;
  const body = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        state.pulled += 1;
        const length = Math.min(left, MB);
        left -= length;
        if (length > 0) controller.enqueue(new Uint8Array(length).fill(7));
        if (left === 0) controller.close();
      }
    },
    { highWaterMark: 0 }
  );
  const request = new Request("http://localhost/api/mcp", {
    method: "POST",
    headers: announce ? { "content-length": String(size) } : {},
    body,
    duplex: "half"
  } as RequestInit);

  return { request, state };
}

describe("reading an MCP call (#644)", () => {
  for (const announce of [true, false]) {
    const how = announce ? "announced" : "not announced";

    test(`a call of 8 MiB arrives whole, one byte more is refused (${how})`, async () => {
      const read = await readMcpCall(call(MCP_CALL_MAX_BYTES, { announce }).request, createConcurrencyGate(1));
      assert.ok(read.ok);
      assert.equal(read.bytes.length, MCP_CALL_MAX_BYTES);
      assert.ok(read.bytes.every((byte) => byte === 7));

      const over = call(MCP_CALL_MAX_BYTES + 1, { announce });
      assert.deepEqual(await readMcpCall(over.request, createConcurrencyGate(1)), { ok: false, reason: "too-large" });
      if (announce) assert.equal(over.state.pulled, 0, "refused unread");
    });

    test(`one large call more than there are places is told to come back, a small one goes on (${how})`, async () => {
      const places = createConcurrencyGate(1);
      const first = await readMcpCall(call(MCP_LARGE_CALL_BYTES + 1, { announce }).request, places);
      assert.ok(first.ok);

      const second = call(MCP_LARGE_CALL_BYTES + 1, { announce });
      assert.deepEqual(await readMcpCall(second.request, places), { ok: false, reason: "busy" });
      if (announce) assert.equal(second.state.pulled, 0, "refused unread");

      const small = await readMcpCall(call(MCP_LARGE_CALL_BYTES, { announce }).request, places);
      assert.ok(small.ok);
      small.release();
      assert.equal((await readMcpCall(call(5 * MB, { announce }).request, places)).ok, false, "a small call held no place");

      first.release();
      first.release();
      const third = await readMcpCall(call(5 * MB, { announce }).request, places);
      assert.ok(third.ok, "the place is free again");
      assert.equal((await readMcpCall(call(5 * MB, { announce }).request, places)).ok, false, "released twice, freed once");
    });
  }

  test("a place is given back when a call is too large after all, or breaks off", async () => {
    const places = createConcurrencyGate(1);
    assert.equal((await readMcpCall(call(MCP_CALL_MAX_BYTES + 1, { announce: false }).request, places)).ok, false);

    let sent = 0;
    const broken = new Request("http://localhost/api/mcp", {
      method: "POST",
      body: new ReadableStream({
        pull(controller) {
          sent += 1;
          if (sent > 5) controller.error(new Error("gone"));
          else controller.enqueue(new Uint8Array(MB));
        }
      }),
      duplex: "half"
    } as RequestInit);
    await assert.rejects(readMcpCall(broken, places), /gone/);

    assert.ok((await readMcpCall(call(5 * MB).request, places)).ok);
  });

  test("a refusal says in words what to do", async () => {
    const tooLarge = mcpCallRefused("too-large");
    assert.equal(tooLarge.status, 413);
    assert.match(await tooLarge.text(), /at most 8 MiB.*6,000,000 bytes together/);

    const busy = mcpCallRefused("busy");
    assert.equal(busy.status, 429);
    assert.equal(busy.headers.get("retry-after"), "5");
    assert.match(await busy.text(), /Nothing was done/);
  });
});
