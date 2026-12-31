// Isomorphic: the parcels a purchase order comes in (#851). Which carriers there are, where each shows a
// parcel, and what of a typed parcel can be saved. Nothing here or on the server asks a carrier anything:
// a link is only opened by the person.

/**
 * The carriers, the last one for any other. `page` is the carrier's public tracking page with the number in
 * its address; for a carrier whose page takes none it would give the page alone. A new carrier is a line here
 * and needs no migration.
 */
const CARRIERS = {
  INPOST: { name: "InPost", page: (number) => `https://inpost.pl/sledzenie-przesylek?number=${number}` },
  DPD: { name: "DPD", page: (number) => `https://tracktrace.dpd.com.pl/parcelDetails?typ=1&p1=${number}` },
  DHL: { name: "DHL", page: (number) => `https://www.dhl.com/pl-pl/home/tracking.html?tracking-id=${number}&submit=1` },
  GLS: { name: "GLS", page: (number) => `https://gls-group.com/PL/pl/sledzenie-paczek/?match=${number}` },
  UPS: { name: "UPS", page: (number) => `https://www.ups.com/track?tracknum=${number}` },
  FEDEX: { name: "FedEx", page: (number) => `https://www.fedex.com/fedextrack/?trknbr=${number}` },
  POCZTA_POLSKA: {
    name: "Poczta Polska / Pocztex",
    page: (number) => `https://emonitoring.poczta-polska.pl/?numer=${number}`
  },
  ORLEN_PACZKA: { name: "Orlen Paczka", page: (number) => `https://www.orlenpaczka.pl/sledz-paczke/?numer=${number}` },
  ALLEGRO: { name: "Allegro", page: (number) => `https://allegro.pl/allegrodelivery/sledzenie-paczki?numer=${number}` },
  RABEN: { name: "Raben", page: (number) => `https://oftc.myraben.com/link/ShipmentInformation?ShipmentNumber=${number}&Language=EN` },
  OTHER: { name: "Other", page: null }
} satisfies Record<string, { name: string; page: ((encodedNumber: string) => string) | null }>;

export type ParcelCarrier = keyof typeof CARRIERS;

export const PARCEL_CARRIERS = Object.keys(CARRIERS) as [ParcelCarrier, ...ParcelCarrier[]];

/** OTHER for one that this release does not know: a later one may have stored it. */
export function toParcelCarrier(carrier: string): ParcelCarrier {
  return Object.hasOwn(CARRIERS, carrier) ? (carrier as ParcelCarrier) : "OTHER";
}

export const parcelCarrierName = (carrier: ParcelCarrier): string => CARRIERS[carrier].name;

/** What is stored of a parcel; the carrier OTHER alone has a link of its own. */
export type ParcelFields = {
  carrier: ParcelCarrier;
  trackingNumber: string | null;
  trackingUrl: string | null;
};

/** Where a parcel can be looked at: its carrier's page with its number, or the link that was pasted. */
export function parcelLink({ carrier, trackingNumber, trackingUrl }: ParcelFields): string | null {
  const { page } = CARRIERS[carrier];
  if (!page) return trackingUrl;
  return trackingNumber ? page(encodeURIComponent(trackingNumber)) : null;
}

/** Far above any carrier's numbers and links. */
const MAX_NUMBER_LENGTH = 100;
const MAX_LINK_LENGTH = 2000;

export type ParcelInput = { carrier: string; trackingNumber?: string | null; trackingUrl?: string | null };
export type ParcelField = keyof ParcelFields;

/**
 * What to store for a parcel as it was typed or sent, or what is wrong with it. A number loses its spaces,
 * which people copy along from a label. A link sent for a carrier of the list is not kept: its link
 * follows from the number, so a parcel that was read can be sent back with another number.
 */
export function readParcel(
  sent: ParcelInput
): { ok: true; parcel: ParcelFields } | { ok: false; field: ParcelField; code: string } {
  if (!Object.hasOwn(CARRIERS, sent.carrier)) return { ok: false, field: "carrier", code: "invalid-parcel-carrier" };
  const carrier = sent.carrier as ParcelCarrier;
  const trackingNumber = cleanTrackingNumber(sent.trackingNumber ?? "") || null;
  if (trackingNumber && trackingNumber.length > MAX_NUMBER_LENGTH) {
    return { ok: false, field: "trackingNumber", code: "invalid-tracking-number" };
  }
  if (carrier !== "OTHER") {
    return trackingNumber
      ? { ok: true, parcel: { carrier, trackingNumber, trackingUrl: null } }
      : { ok: false, field: "trackingNumber", code: "missing-tracking-number" };
  }
  const trackingUrl = readLink(sent.trackingUrl ?? "");
  return trackingUrl
    ? { ok: true, parcel: { carrier, trackingNumber, trackingUrl } }
    : { ok: false, field: "trackingUrl", code: "invalid-tracking-url" };
}

export const cleanTrackingNumber = (typed: string) => typed.replace(/\s+/g, "");

/** An address of the web. Any other kind could run a script or open a program when it is clicked. */
function readLink(typed: string): string | null {
  const text = typed.trim();
  if (text.length > MAX_LINK_LENGTH || !URL.canParse(text)) return null;
  const { protocol, href } = new URL(text);
  return protocol === "http:" || protocol === "https:" ? href : null;
}

export const isSameParcel = (a: ParcelFields, b: ParcelFields) =>
  a.carrier === b.carrier && a.trackingNumber === b.trackingNumber && a.trackingUrl === b.trackingUrl;

/**
 * Whether an order's parcels can change (the owner, 2026-12-31): from the moment it is placed, also once it
 * is received or closed. The server refuses a draft and a cancelled order (`assertOrderTakesParcels`).
 */
export const takesParcels = (status: string) => status !== "DRAFT" && status !== "CANCELLED";
