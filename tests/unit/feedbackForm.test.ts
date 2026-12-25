import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { feedbackCopy } from "../../src/app/feedback/feedback-copy";
import { pastedFiles } from "../../src/app/feedback/pasted-files";
import { attachmentLimitError, FEEDBACK_ATTACHMENT_MAX_FILES } from "../../src/server/feedback/feedbackAttachmentPolicy";
import { FEEDBACK_KINDS } from "../../src/server/feedback/feedbackPolicy";

/** The form of "Send feedback" (#653). */

const picture = new File([new Uint8Array([1, 2, 3])], "image.png", { type: "image/png" });

function clipboard(files: File[], text: Record<string, string> = {}) {
  return { files: files as unknown as FileList, getData: (type: string) => text[type] ?? "" };
}

describe("pasting into the feedback form (#653)", () => {
  test("a screenshot, a picture copied from a page and copied files are taken", () => {
    assert.deepEqual(pastedFiles(clipboard([picture])), [picture]);
    assert.deepEqual(pastedFiles(clipboard([picture], { "text/html": '<img src="x">' })), [picture]);
    assert.deepEqual(pastedFiles(clipboard([picture, picture], { "text/plain": "a.png" })), [picture, picture]);
  });

  test("text stays text, also when it brings a picture of itself", () => {
    assert.deepEqual(pastedFiles(null), []);
    assert.deepEqual(pastedFiles(clipboard([], { "text/plain": "It broke" })), []);
    assert.deepEqual(pastedFiles(clipboard([picture], { "text/plain": "10k", "text/html": "<table></table>" })), []);
  });

  test("a sixth file is refused in words, as when it is picked", () => {
    const sizes = Array.from({ length: FEEDBACK_ATTACHMENT_MAX_FILES }, () => picture.size);

    assert.equal(attachmentLimitError(sizes), null);
    const refused = attachmentLimitError([...sizes, ...pastedFiles(clipboard([picture])).map((file) => file.size)]);
    assert.equal(refused, "feedback-attachments-too-many");
    assert.equal(feedbackCopy.errors[refused], "Attach at most 5 files.");
  });
});

test("the kinds are Problem, Idea and Question, in this order", () => {
  assert.deepEqual(FEEDBACK_KINDS.map((kind) => feedbackCopy.kinds[kind]), ["Problem", "Idea", "Question"]);
});
