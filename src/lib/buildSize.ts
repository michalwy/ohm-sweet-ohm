/**
 * How large a build may be. A started build has a row for each designator of each unit, all written by
 * one save and read together by the assembly list; assembling a unit writes all of that unit's.
 */

/** The most designators one unit may have (a panel of 64 × 64 LEDs has 4,096). */
export const MAX_DESIGNATORS_PER_UNIT = 10_000;

/** The most designators all units of a build may have together, e.g. 250 boards of 200. */
export const MAX_DESIGNATORS_PER_BUILD = 50_000;

/** `lines` holds the number of designators of each line. */
export function isBuildTooLarge(lines: number[], units: number): boolean {
  const perUnit = lines.reduce((sum, designators) => sum + designators, 0);

  return perUnit > MAX_DESIGNATORS_PER_UNIT || perUnit * units > MAX_DESIGNATORS_PER_BUILD;
}
