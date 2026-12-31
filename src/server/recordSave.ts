import "server-only";

import { toActionErrorCode } from "@/server/actionErrors";
import { CONCURRENT_CHANGE_TRY_AGAIN } from "@/server/db/retryableErrors";

/**
 * What the saves of whole records have in common (#804, #808, #809): a record with its lines is saved at once or
 * not at all, each change beside what the person saw, and a refused save names every place it was refused
 * at. The records' own rules are in `purchaseOrderSave.ts`, `shoppingListSave.ts` and
 * `bomSave.ts`.
 */

/** What is saved now is no longer what was seen in the same place. */
export const CHANGED_MEANWHILE = "changed-meanwhile";

/** Where something was refused: on the record itself, or on one of its lines. */
export type SavePlace<On extends string> = {
  on: On;
  /**
   * Which of the lists that were sent the line stands in, and where. Not its id: a refusal repeats no
   * identifier, not even one that was sent.
   */
  list?: "added" | "changed" | "removed";
  index?: number;
};

export type SaveRefusal<On extends string> = SavePlace<On> & {
  /** The fields it is about; none when it is about the whole record or line. */
  fields: string[];
  code: string;
  details?: Record<string, string>;
};

/** Everything a save was refused for, each at its place. The error's own code is the first one's. */
export class SaveRefusedError<On extends string = string> extends Error {
  constructor(readonly refusals: SaveRefusal<On>[]) {
    super(refusals[0]!.code);
    this.name = "SaveRefusedError";
  }
}

/** Collects refusals, so that a save names all of them and not only the first. */
export class SaveRefusals<On extends string> {
  private readonly found: SaveRefusal<On>[] = [];

  /** `detailsOf` gives what a rule's refusal says beside its code. */
  constructor(private readonly detailsOf: (error: Error) => Record<string, string> | undefined = () => undefined) {}

  add(place: SavePlace<On>, fields: string[], code: string, details?: Record<string, string>) {
    this.found.push({ ...place, fields, code, ...(details ? { details } : {}) });
  }

  /** What the check gives, or undefined with its refusal noted. */
  check<T>(place: SavePlace<On>, fields: string[], run: () => T): T | undefined {
    try {
      return run();
    } catch (error) {
      this.note(place, fields, error);
      return undefined;
    }
  }

  async checkAsync<T>(place: SavePlace<On>, fields: string[], run: () => Promise<T>): Promise<T | undefined> {
    try {
      return await run();
    } catch (error) {
      this.note(place, fields, error);
      return undefined;
    }
  }

  assertNone() {
    if (this.found.length > 0) throw new SaveRefusedError(this.found);
  }

  private note(place: SavePlace<On>, fields: string[], error: unknown) {
    // Not about a place: the save as a whole is sent again.
    if (!isRefusal(error) || error.message === CONCURRENT_CHANGE_TRY_AGAIN) throw error;
    this.add(place, fields, error.message, this.detailsOf(error));
  }
}

/** Whether something thrown is a rule's refusal, which carries a code, and not a fault. */
export function isRefusal(error: unknown): error is Error {
  return error instanceof Error && /^[a-z0-9]+(-[a-z0-9]+)+$/.test(error.message);
}

/** The fields whose value is no longer the one that was seen. */
export function staleFields<T, F extends string>(
  readers: Record<F, (seen: T) => unknown>,
  fields: F[],
  seen: T,
  now: T
): F[] {
  return fields.filter((field) => readers[field](seen) !== readers[field](now));
}

/** Notes what is named but not there (`notFound`), or named twice, and answers what is left to judge. */
export function findNamed<On extends string, Row extends { id: string }, Named extends { id: string }>(
  refusals: SaveRefusals<On>,
  { on, list, notFound }: { on: On; list: "changed" | "removed"; notFound: string },
  rows: Row[],
  named: Named[],
  taken: Set<string>
): Array<{ row: Row; named: Named; place: SavePlace<On> }> {
  const byId = new Map(rows.map((row) => [row.id, row]));
  return named.flatMap((one, index) => {
    const place: SavePlace<On> = { on, list, index };
    const row = taken.has(one.id) ? undefined : byId.get(one.id);
    taken.add(one.id);
    if (row) return [{ row, named: one, place }];
    refusals.add(place, [], notFound);
    return [];
  });
}

/** How the app's action answers a save. */
export type SaveActionResult<Data, On extends string> =
  | { ok: true; data: Data; submittedAt: number }
  /** `refusals` names every place that was refused; none when it is about no place, as `concurrent-change-try-again`. */
  | { ok: false; error: string; refusals: SaveRefusal<On>[]; submittedAt: number };

export function saveRefused<On extends string>(error: unknown, fallbackCode: string): SaveActionResult<never, On> {
  const refusals = error instanceof SaveRefusedError ? (error.refusals as SaveRefusal<On>[]) : [];
  return { ok: false, error: toActionErrorCode(error, fallbackCode), refusals, submittedAt: Date.now() };
}
