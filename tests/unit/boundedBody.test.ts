import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { readBoundedBody, withBoundedBody } from "../../src/server/boundedBody";

/** A request whose body arrives in pieces of 4 bytes; `pulled` counts those that were asked for. */
function inPieces(pieces: number, headers: Record<string, string> = {}) {
  const state = { pulled: 0 };
  const body = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        state.pulled += 1;
        controller.enqueue(new Uint8Array(4).fill(0x61));
        if (state.pulled === pieces) controller.close();
      }
    },
    { highWaterMark: 0 }
  );

  return {
    request: new Request("http://localhost/a?b=c", { method: "POST", headers, body, duplex: "half" } as RequestInit),
    state
  };
}

describe("reading a body of a bounded size", () => {
  test("a body is read only up to the limit, whatever it announced (#536)", async () => {
    const small = new Request("http://localhost/", { method: "POST", body: new Uint8Array(10) });
    assert.equal((await readBoundedBody(small, 10))?.byteLength, 10);

    const large = new Request("http://localhost/", {
      method: "POST",
      headers: { "content-length": "5" },
      body: new Uint8Array(11)
    });
    assert.equal(await readBoundedBody(large, 10), null);

    let pulled = 0;
    const endless = new Request("http://localhost/", {
      method: "POST",
      body: new ReadableStream({
        pull(controller) {
          pulled += 1;
          controller.enqueue(new Uint8Array(4));
        }
      }),
      duplex: "half"
    } as RequestInit);
    assert.equal(await readBoundedBody(endless, 10), null);
    assert.ok(pulled <= 4, `stopped reading after the limit (${pulled} chunks)`);

    assert.equal(await readBoundedBody(new Request("http://localhost/"), 10), null);
  });

  test("one that announces more is refused unread", async () => {
    const { request, state } = inPieces(3, { "content-length": "12" });

    assert.equal(await readBoundedBody(request, 11), null);
    assert.equal(state.pulled, 0);
  });
});

describe("a request with its body read already", () => {
  test("is the same request for the code that reads it", async () => {
    const request = new Request("http://localhost/a?b=c", {
      method: "PUT",
      headers: { "content-type": "application/x-www-form-urlencoded", "x-own": "1" },
      body: "name=%C5%81"
    });
    const read = await withBoundedBody(request, 11);

    assert.ok(read);
    assert.equal(read.url, request.url);
    assert.equal(read.method, "PUT");
    assert.deepEqual([...read.headers], [...request.headers]);
    assert.equal((await read.formData()).get("name"), "Ł");
  });

  test("a body of the limit is taken, one of more is not, announced or not", async () => {
    for (const headers of [{}, { "content-length": "12" }] as Array<Record<string, string>>) {
      const taken = await withBoundedBody(inPieces(3, headers).request, 12);
      assert.equal(await taken?.text(), "a".repeat(12));

      assert.equal(await withBoundedBody(inPieces(3, headers).request, 11), null);
    }
  });

  test("a request without a body is given back as it is, a broken one is refused", async () => {
    const without = new Request("http://localhost/");
    assert.equal(await withBoundedBody(without, 0), without);

    const broken = new Request("http://localhost/", {
      method: "POST",
      body: new ReadableStream({ pull: (controller) => controller.error(new Error("the connection is gone")) }),
      duplex: "half"
    } as RequestInit);
    assert.equal(await withBoundedBody(broken, 10), null);
  });
});
