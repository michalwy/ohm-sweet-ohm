/**
 * The message for a `stock-reserved-by-build` refusal (#409), from a copy template with `{free}`,
 * `{requested}`, `{part}`, `{location}` and `{builds}` placeholders and the error's details
 * (`src/server/inventory/stockReservedError.ts`). Pure, for client components and unit tests.
 */
export function formatStockReservedMessage(
  template: string,
  details: Partial<Record<string, string>> | null | undefined
): string {
  return template
    .replaceAll("{free}", details?.freeQuantity ?? "0")
    .replaceAll("{requested}", details?.requestedQuantity ?? "")
    .replaceAll("{part}", details?.catalogNumber ?? "")
    .replaceAll("{location}", details?.locationName ?? "")
    .replaceAll("{builds}", details?.builds ?? "");
}
