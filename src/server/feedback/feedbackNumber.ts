import { createHash } from "node:crypto";

/**
 * A report's number (#723, ADR 0041): five characters a person can read out, such as `4W8PM`. It is
 * worked out from the report's id and stored nowhere, so reports from before have one too, and
 * whoever knows the id arrives at the same number. Two reports can share one: people use it to name
 * a report, code and links use the id. It opens nothing.
 *
 * How it is made is fixed, because numbers that people have written down must stay true.
 */

/** No 0, 1, I, L or O, which look alike, and no vowels, so that no word comes out. */
const CHARACTERS = "23456789BCDFGHJKMNPQRSTVWXYZ";
const LENGTH = 5;
const BASE = BigInt(CHARACTERS.length);

export function feedbackNumber(reportId: string): string {
  let rest = createHash("sha256").update(reportId, "utf8").digest().readBigUInt64BE(0) % BASE ** BigInt(LENGTH);
  let number = "";

  for (let place = 0; place < LENGTH; place += 1) {
    number = CHARACTERS[Number(rest % BASE)] + number;
    rest /= BASE;
  }

  return number;
}

/** A number as somebody typed it, in the form it is shown in; null when it cannot be one. */
export function parseFeedbackNumber(text: string): string | null {
  const number = text.trim().toUpperCase();

  return number.length === LENGTH && [...number].every((character) => CHARACTERS.includes(character)) ? number : null;
}
