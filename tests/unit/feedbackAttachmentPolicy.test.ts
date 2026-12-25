import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  attachmentLimitError,
  contentDisposition,
  createConcurrencyGate,
  detectImageType,
  FEEDBACK_ATTACHMENT_MAX_BYTES,
  FEEDBACK_MCP_ATTACHMENTS_MAX_TOTAL_BYTES,
  feedbackClientKey,
  mcpAttachmentLimitError,
  readBoundedBody,
  safeAttachmentName,
  servedContentType
} from "../../src/server/feedback/feedbackAttachmentPolicy";

const bytes = (...values: number[]) => new Uint8Array(values);
const text = (value: string) => new TextEncoder().encode(value);
const MB = 1024 * 1024;

describe("feedback attachments (#515)", () => {
  test("at most 5 files, none empty or over 10 MB, at most 20 MB together", () => {
    assert.equal(attachmentLimitError([]), null);
    assert.equal(attachmentLimitError([1, 2, 3, 4, 5]), null);
    assert.equal(attachmentLimitError([1, 2, 3, 4, 5, 6]), "feedback-attachments-too-many");
    assert.equal(attachmentLimitError([10 * MB, 10 * MB]), null);
    assert.equal(attachmentLimitError([FEEDBACK_ATTACHMENT_MAX_BYTES + 1]), "feedback-attachment-too-large");
    assert.equal(attachmentLimitError([10 * MB, 10 * MB, 1]), "feedback-attachments-too-large");
    assert.equal(attachmentLimitError([0]), "feedback-attachment-empty");
  });

  test("over MCP at most 3,000,000 bytes together, in one file or several (#644)", () => {
    assert.equal(FEEDBACK_MCP_ATTACHMENTS_MAX_TOTAL_BYTES, 3_000_000);
    assert.equal(mcpAttachmentLimitError([]), null);
    assert.equal(mcpAttachmentLimitError([3_000_000]), null);
    assert.equal(mcpAttachmentLimitError([1_000_000, 2_000_000]), null);
    assert.equal(mcpAttachmentLimitError([3_000_001]), "feedback-attachments-over-mcp-limit");
    assert.equal(mcpAttachmentLimitError([1_000_000, 2_000_000, 1]), "feedback-attachments-over-mcp-limit");
  });

  test("a file is an image only when its bytes are one", () => {
    assert.equal(detectImageType(bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0)), "image/png");
    assert.equal(detectImageType(bytes(0xff, 0xd8, 0xff, 0xe0)), "image/jpeg");
    assert.equal(detectImageType(text("GIF89a....")), "image/gif");
    assert.equal(detectImageType(text("GIF87a....")), "image/gif");
    assert.equal(detectImageType(text("RIFF\u0000\u0000\u0000\u0000WEBPVP8 ")), "image/webp");

    for (const notImage of [
      text('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'),
      text("<!doctype html><script>alert(1)</script>"),
      text("%PDF-1.7"),
      text("RIFF\u0000\u0000\u0000\u0000WAVEfmt "),
      bytes(0x89, 0x50, 0x4e),
      bytes()
    ]) {
      assert.equal(detectImageType(notImage), null);
      assert.equal(servedContentType(notImage), "application/octet-stream");
    }
  });

  test("a stored name is the last path segment without control characters", () => {
    assert.equal(safeAttachmentName("C:\\Users\\me\\screen shot.png"), "screen shot.png");
    assert.equal(safeAttachmentName("../../etc/passwd"), "passwd");
    assert.equal(safeAttachmentName("a\u0000b\nc.txt"), "abc.txt");
    assert.equal(safeAttachmentName("  "), "attachment");
    assert.equal(safeAttachmentName("x".repeat(300)).length, 200);
  });

  test("the download name is quoted safely, with the UTF-8 name beside it", () => {
    assert.equal(contentDisposition("log.txt", false), `attachment; filename="log.txt"; filename*=UTF-8''log.txt`);
    assert.equal(
      contentDisposition('zrzut "ekranu" ł.png', true),
      `inline; filename="zrzut _ekranu_ _.png"; filename*=UTF-8''zrzut%20%22ekranu%22%20%C5%82.png`
    );
  });

  test("an anonymous reporter is keyed by the address the nearest proxy appended (#536)", () => {
    assert.equal(feedbackClientKey(new Headers({ "x-forwarded-for": "1.2.3.4, 203.0.113.7" })), "203.0.113.7");
    assert.equal(feedbackClientKey(new Headers({ "x-forwarded-for": "203.0.113.7" })), "203.0.113.7");
    assert.equal(feedbackClientKey(new Headers({ "x-real-ip": "198.51.100.2" })), "198.51.100.2");
    assert.equal(feedbackClientKey(new Headers()), "unknown");
  });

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

  test("the upload gate holds at most its limit at once", () => {
    const gate = createConcurrencyGate(2);

    assert.equal(gate.tryAcquire(), true);
    assert.equal(gate.tryAcquire(), true);
    assert.equal(gate.tryAcquire(), false);
    gate.release();
    assert.equal(gate.tryAcquire(), true);
  });
});
