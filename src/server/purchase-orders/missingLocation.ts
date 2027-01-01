import type { InputIssue } from "@/server/api/operations";

/**
 * Pieces of an order that need a storage location and were sent without one (#906). The code is the one a
 * stock movement without its location has always answered; the API also gets what to send, and where.
 */
export class MissingLocationError extends Error {
  /** Passed on by the API. */
  readonly issues: InputIssue[];
  /** The API's message, in place of the code in words. */
  readonly publicMessage: string;

  constructor(places: Array<{ path: string; message: string }>) {
    super("invalid-entry-shape");
    this.issues = places.map(({ path, message }) => ({ path, code: "missing-location", message }));
    this.publicMessage = places.map(({ message }) => message).join(" ");
  }
}
