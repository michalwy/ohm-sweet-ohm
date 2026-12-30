import type { AttributeListItem } from "@/server/parts/attributeMutations";
import type { PartsListItem } from "@/server/parts/getParts";

/**
 * The attributes that these parts have values of and the page does not know: they were created after it
 * was opened (#768). Ids, each once, in a fixed order.
 */
export function getNewAttributeIds(
  parts: ReadonlyArray<Pick<PartsListItem, "attributeValues">>,
  workspaceAttributes: ReadonlyArray<Pick<AttributeListItem, "id">>
): string[] {
  const known = new Set(workspaceAttributes.map((attribute) => attribute.id));
  const ids = parts.flatMap((part) => part.attributeValues.map((value) => value.attributeId));

  return [...new Set(ids.filter((id) => !known.has(id)))].sort();
}
