import type { UsageEvent } from "@/server/telemetry/usageEvents";

/** What the settings page says about counting use (#659). Never that it is anonymous: a workspace is often one person. */
export const usageCountingCopy = {
  title: "Counting use",
  intro:
    "This installation counts which parts of OhmSweetOhm are used. It notes that something was done and whether it was done in the app or by a connected tool, never what it was about.",
  counted: "What is counted:",
  who: "It does not name anybody. This workspace stands there as a code, not by its name.",
  notCovered: "Reports of errors, and events that belong to no workspace, are not covered by this switch.",
  switchLabel: "Count the use of this workspace",
  effect: "Switched off, nothing new is counted from that moment. What was counted before stays.",
  savedOn: "Use is counted.",
  savedOff: "Use is no longer counted.",
  permissionDenied: "You do not have permission to change this.",
  unavailable: "The change could not be saved. Please try again."
};

/** The counted events in the reader's words; a new event does not compile without one. */
export const usageEventCopy: Record<UsageEvent, string> = {
  workspace_created: "a workspace is created",
  invitation_created: "somebody is invited",
  member_joined: "somebody joins",
  part_created: "a part is created, and whether by hand or from which supplier's data",
  stock_added: "stock is added by hand",
  stock_take_posted: "a stock-take is posted",
  shopping_list_converted: "a shopping list becomes a purchase order",
  order_placed: "a purchase order is marked as ordered",
  order_received: "a delivery is received",
  design_created: "a design is created",
  build_started: "a build is started",
  build_closed: "a build is completed",
  feedback_sent: "feedback is sent"
};
