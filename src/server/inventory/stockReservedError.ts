/**
 * A movement or a build start that would take stock another build has reserved at a location
 * (#409). Stock a started build holds there is not free: a manual issue or a negative adjustment
 * may take only what is left once the reservations are set aside, and a build starts only if each
 * of its source locations still has enough free stock net of what other builds hold.
 *
 * The code is `stock-reserved-by-build`; `details` says how much is free at the location and which
 * builds hold the rest, for the UI's message and for the REST and MCP error (`details`, string
 * values only). Pure, so unit tests can load it.
 */
export type ReservingBuild = {
  buildId: string;
  /** How the build is shown elsewhere: design name, revision and target quantity ("Board r1 ×2"). */
  label: string;
  /** Units of the part this build holds at the location. */
  quantity: string;
};

export type StockReservedDetails = {
  partId: string;
  catalogNumber: string;
  locationId: string;
  locationName: string;
  requestedQuantity: string;
  freeQuantity: string;
  builds: ReservingBuild[];
};

export const STOCK_RESERVED_BY_BUILD = "stock-reserved-by-build";

export class StockReservedByBuildError extends Error {
  readonly code = STOCK_RESERVED_BY_BUILD;

  constructor(readonly reservation: StockReservedDetails) {
    super(STOCK_RESERVED_BY_BUILD);
    this.name = "StockReservedByBuildError";
  }

  /** Passed on by the REST and MCP adapters as the error's `details`. */
  get details(): Record<string, string> {
    return toStockReservedErrorDetails(this.reservation);
  }
}

export function toStockReservedErrorDetails(reservation: StockReservedDetails): Record<string, string> {
  return {
    partId: reservation.partId,
    catalogNumber: reservation.catalogNumber,
    locationId: reservation.locationId,
    locationName: reservation.locationName,
    requestedQuantity: reservation.requestedQuantity,
    freeQuantity: reservation.freeQuantity,
    buildIds: reservation.builds.map((build) => build.buildId).join(","),
    builds: formatReservingBuilds(reservation.builds)
  };
}

/** "Board r1 ×2 (4), Amp r3 ×1 (2)": each build that holds stock, with how many units it holds. */
export function formatReservingBuilds(builds: ReservingBuild[]): string {
  return builds.map((build) => `${build.label} (${build.quantity})`).join(", ");
}

export function formatBuildLabel(build: {
  designName: string;
  revisionNumber: number;
  targetQuantity: number;
}): string {
  return `${build.designName} r${build.revisionNumber} ×${build.targetQuantity}`;
}
