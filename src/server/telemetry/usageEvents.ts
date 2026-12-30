import { createHmac } from "node:crypto";

/**
 * The events by which an installation counts its use, where it is set up to (#659, ADR 0054). **The owner
 * approved this list on 2026-12-30; each change of it is his decision.**
 *
 * An event says that something was done in a workspace and how, never what it was about or who did it. A
 * property is one word of a closed list; add another kind (yes or no, a count, a duration, larger ones in
 * ranges) when an event needs it. Never a name, a text, an amount or an identifier.
 *
 * A name is snake case, the thing and then the past verb. Pure, so unit tests and the page can load it.
 */
export const USAGE_EVENTS = {
  workspace_created: {},
  invitation_created: {},
  member_joined: {},
  part_created: { source: ["by_hand", "digikey", "mouser", "tme"] },
  stock_added: {},
  stock_take_posted: {},
  shopping_list_converted: {},
  order_placed: {},
  order_received: {},
  design_created: {},
  build_started: {},
  build_closed: {},
  feedback_sent: {}
} as const satisfies Record<string, Record<string, readonly string[]>>;

export type UsageEvent = keyof typeof USAGE_EVENTS;

export type UsageProperties<TEvent extends UsageEvent> = {
  [TName in keyof (typeof USAGE_EVENTS)[TEvent]]: (typeof USAGE_EVENTS)[TEvent][TName] extends readonly (infer TWord)[]
    ? TWord
    : never;
};

/** The properties the list names for the event, each a word of its list; any other word is `other`. */
export function heldProperties(event: UsageEvent, given: Record<string, unknown>): Record<string, string> {
  const words: Record<string, readonly string[]> = USAGE_EVENTS[event];

  return Object.fromEntries(
    Object.entries(words).map(([name, list]) => [name, list.find((word) => word === given[name]) ?? "other"])
  );
}

/** What stands for a workspace in its events: the same each time, and nobody without the key can tell whose. */
export function workspacePseudonym(key: string, workspaceId: string): string {
  return digest(key, "workspace", workspaceId).toString("base64url").slice(0, 32);
}

/**
 * The event's own number, made from the work it counts, so that the receiving end takes the same work once.
 * In the form of a UUID (version 8, RFC 9562).
 */
export function eventNumber(key: string, event: UsageEvent, work: string): string {
  const bytes = digest(key, event, work).subarray(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x80;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;

  return bytes.toString("hex").replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5");
}

function digest(key: string, ...about: string[]) {
  return createHmac("sha256", key).update(JSON.stringify(about)).digest();
}
