import { randomUUID } from "node:crypto";

/**
 * Ids in ascending order, for rows written in one statement. They have the same time, so what reads them
 * in the order they were given takes them by time and then by id.
 */
export function createAscendingIds(count: number): string[] {
  return Array.from({ length: count }, () => randomUUID()).sort();
}
