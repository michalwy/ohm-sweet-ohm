import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { createElement, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { InlineEdit } from "@/app/inline-edit";
import { inlineEditKey, inlineRefusal, stepInlineEdit, type InlineEditEvent, type InlineEditState } from "@/lib/inlineEdit";

/** Everything that was saved on the way, and where the field ended. */
function run(events: InlineEditEvent[], value = "20") {
  const saves: string[] = [];
  const state = events.reduce<InlineEditState>(
    (before, event) => {
      const { state: next, save } = stepInlineEdit(before, event, value);
      if (save !== undefined) saves.push(save);
      return next;
    },
    { kind: "shown" }
  );
  return { state, saves };
}

const open: InlineEditEvent = { type: "open" };
const type = (text: string): InlineEditEvent => ({ type: "input", text });
const [enter, leave, escape, again, saved] = (["enter", "leave", "escape", "again", "saved"] as const).map((name) => ({ type: name }));
const refused: InlineEditEvent = { type: "refused", reason: "Whole pieces only." };

describe("a value edited where it stands", () => {
  test("opens with what is stored", () => {
    assert.deepEqual(run([open]).state, { kind: "typing", text: "20", refused: null });
  });

  test("is saved when the field is left, and on Enter, once", () => {
    for (const end of [leave!, enter!]) {
      assert.deepEqual(run([open, type("25"), end]), { state: { kind: "saving", text: "25" }, saves: ["25"] });
      // The field goes away with Enter, and is left by that.
      assert.deepEqual(run([open, type("25"), end, leave!, saved!]), { state: { kind: "shown" }, saves: ["25"] });
    }
  });

  test("left as it was, it saves nothing", () => {
    for (const end of [leave!, enter!]) assert.deepEqual(run([open, type("2"), type(" 20 "), end]), { state: { kind: "shown" }, saves: [] });
  });

  test("Escape brings the old value back", () => {
    assert.deepEqual(run([open, type("25"), escape!, leave!]), { state: { kind: "shown" }, saves: [] });
    assert.deepEqual(run([open, type("2.5"), enter!, refused, escape!]).state, { kind: "shown" });
  });

  test("a refused text stays in the field with its reason, until something else is typed", () => {
    const { state } = run([open, type("2.5"), leave!, refused]);
    assert.equal(state.kind === "typing" && state.text, "2.5");
    assert.equal(inlineRefusal(state), "Whole pieces only.");
    assert.equal(inlineRefusal(stepInlineEdit(state, type("2"), "20").state), null);
    assert.equal(inlineRefusal(stepInlineEdit(state, type("2.5"), "20").state), "Whole pieces only.");
  });

  test("a refused text is sent again on Enter or once nothing is in its way, not by passing through", () => {
    const before = [open, type("25"), enter!, refused];
    assert.deepEqual(run([...before, leave!]).saves, ["25"]);
    assert.deepEqual(run([...before, enter!]).saves, ["25", "25"]);
    assert.deepEqual(run([...before, again!]).saves, ["25", "25"]);
    assert.deepEqual(run([...before, type("26"), leave!]).saves, ["25", "26"]);
  });

  test("nothing is typed over a save that is under way", () => {
    assert.deepEqual(run([open, type("25"), enter!, open, type("9"), enter!]), { state: { kind: "saving", text: "25" }, saves: ["25"] });
  });

  test("the keys: Shift+Enter is a new line in a long text only, and none counts while a letter is composed", () => {
    const key = (name: string, shiftKey = false, isComposing = false) => ({ key: name, shiftKey, isComposing });
    assert.equal(inlineEditKey(key("Enter"), false), "enter");
    assert.equal(inlineEditKey(key("Enter", true), false), "enter");
    assert.equal(inlineEditKey(key("Enter"), true), "enter");
    assert.equal(inlineEditKey(key("Enter", true), true), null);
    assert.equal(inlineEditKey(key("Escape"), true), "escape");
    assert.equal(inlineEditKey(key("Enter", false, true), false), null);
    assert.equal(inlineEditKey(key("a"), false), null);
  });
});

describe("InlineEdit", () => {
  const html = (props: Partial<ComponentProps<typeof InlineEdit>>) =>
    renderToStaticMarkup(
      createElement(InlineEdit, {
        canEdit: true,
        label: "Quantity: NE555P",
        value: "20",
        onLost: () => {},
        onSave: async () => null,
        ...props
      })
    );

  test("a value that can be edited is a button, reached with Tab, that names it", () => {
    assert.match(html({}), /^<button[^>]*aria-label="Quantity: NE555P, 20"[^>]*>20<\/button>$/);
    assert.doesNotMatch(html({}), /tabindex/i);
    assert.match(html({ value: "" }), /aria-label="Quantity: NE555P, no value"[^>]*>.*—/);
  });

  test("a locked one is plain text", () => {
    assert.match(html({ canEdit: false }), /^<span[^>]*>20<\/span>$/);
    assert.doesNotMatch(html({ canEdit: false }), /button|input|hover|cursor/);
    assert.match(html({ canEdit: false, value: "" }), /—/);
  });
});
