// Isomorphic: what one value that is edited where it stands does (#807), without React, so that tests cover
// it. The field itself is `src/app/inline-edit.tsx`.

export type InlineEditState =
  | { kind: "shown" }
  /** `refused` is what was sent last and why it was not taken; it stands while the text is still that. */
  | { kind: "typing"; text: string; refused: { text: string; reason: string } | null }
  | { kind: "saving"; text: string };

export type InlineEditEvent =
  | { type: "open" }
  | { type: "input"; text: string }
  | { type: "enter" }
  | { type: "leave" }
  | { type: "escape" }
  /** What was in the way of a save is gone, such as a missing exchange rate. */
  | { type: "again" }
  | { type: "saved" }
  | { type: "refused"; reason: string };

const SHOWN: InlineEditState = { kind: "shown" };

/** The next state, and the text to save if the event asks for a save. `value` is what is stored now. */
export function stepInlineEdit(
  state: InlineEditState,
  event: InlineEditEvent,
  value: string
): { state: InlineEditState; save?: string } {
  switch (event.type) {
    case "open":
      return { state: state.kind === "shown" ? { kind: "typing", text: value, refused: null } : state };
    case "input":
      return { state: state.kind === "typing" ? { ...state, text: event.text } : state };
    case "escape":
      return { state: state.kind === "typing" ? SHOWN : state };
    case "enter":
    case "leave":
    case "again": {
      if (state.kind !== "typing") return { state };
      const { text, refused } = state;
      // As it was, it saves nothing (#595).
      if (text.trim() === value.trim()) return { state: SHOWN };
      // Passing through the field again is no wish to send the same text again.
      if (event.type === "leave" && refused?.text === text) return { state };
      return { state: { kind: "saving", text }, save: text };
    }
    case "saved":
      return { state: state.kind === "saving" ? SHOWN : state };
    case "refused":
      return {
        state:
          state.kind === "saving"
            ? { kind: "typing", text: state.text, refused: { text: state.text, reason: event.reason } }
            : state
      };
  }
}

/** Why the text in the field is not taken, while it is still the one that was refused. */
export function inlineRefusal(state: InlineEditState): string | null {
  return state.kind === "typing" && state.refused?.text === state.text ? state.refused.reason : null;
}

/** What a key does in the field. In a long text Shift+Enter starts a new line. */
export function inlineEditKey(key: { key: string; shiftKey: boolean; isComposing: boolean }, isLong: boolean) {
  if (key.isComposing) return null;
  if (key.key === "Escape") return "escape";
  return key.key === "Enter" && !(isLong && key.shiftKey) ? "enter" : null;
}
