// The place, the height and the keys of the details panel under a list. Pure, so unit tests can
// reach it without a DOM.

/** Below this the panel's header leaves no room for its content. */
export const DETAIL_PANEL_MIN_HEIGHT = 160;
/** What always stays to the list: its toolbar, the column headings and a few rows. */
export const LIST_MIN_HEIGHT = 240;
/** The space between the list and the panel; the same as `gap-3` on their container. */
export const DETAIL_PANEL_GAP = 12;
/** How much of the page the panel takes until somebody drags its edge. */
const DEFAULT_SHARE = 0.45;

/**
 * The panel's height in `available` pixels, the height list and panel share. `wanted` is what was
 * dragged or remembered, or null. In a window too low for both minimums each takes half.
 */
export function getDetailPanelHeight(available: number, wanted: number | null): number {
  const space = Math.max(0, available - DETAIL_PANEL_GAP);

  if (space < DETAIL_PANEL_MIN_HEIGHT + LIST_MIN_HEIGHT) {
    return Math.floor(space / 2);
  }

  const height = wanted ?? space * DEFAULT_SHARE;
  return Math.round(Math.min(space - LIST_MIN_HEIGHT, Math.max(DETAIL_PANEL_MIN_HEIGHT, height)));
}

/** The remembered height, or null when nothing usable is stored. */
export function parseStoredPanelHeight(stored: string | null): number | null {
  const height = stored === null ? NaN : Number.parseFloat(stored);
  return Number.isFinite(height) && height > 0 ? height : null;
}

const NOT_TYPED_IN_INPUT_TYPES = new Set([
  "button",
  "checkbox",
  "color",
  "file",
  "image",
  "radio",
  "range",
  "reset",
  "submit"
]);

/** Whether the focused element is a field somebody may be typing or choosing in. */
export function isFieldBeingEdited(
  element: { tagName?: string; type?: string; isContentEditable?: boolean } | null
): boolean {
  if (!element) return false;
  if (element.isContentEditable) return true;

  const tagName = element.tagName?.toUpperCase();
  if (tagName === "TEXTAREA" || tagName === "SELECT") return true;
  return tagName === "INPUT" && !NOT_TYPED_IN_INPUT_TYPES.has(element.type ?? "text");
}

/**
 * Whether a key press closes the panel: Escape, unless something else takes it first. An open menu or
 * dropdown says so with `preventDefault`; an open dialog (or browser popover) and a field being edited
 * are found by the caller.
 */
export function isPanelCloseKey(event: {
  key: string;
  defaultPrevented: boolean;
  isComposing: boolean;
  isLayerOpen: boolean;
  isFieldBeingEdited: boolean;
}): boolean {
  return (
    event.key === "Escape" &&
    !event.defaultPrevented &&
    !event.isComposing &&
    !event.isLayerOpen &&
    !event.isFieldBeingEdited
  );
}
