import "server-only";

import type { PartLifecycleStatus } from "@/lib/partLifecycle";

export type SupplierProviderKey = "digikey" | "mouser" | "tme";

/**
 * A supplier's prices for one product, as its lookup answer gives them (#421): quantity breaks in
 * one currency. Read from the answer the lookup already receives; never requested on its own here.
 */
export type SupplierItemPrices = {
  currency: string;
  supplierSku: string | null;
  breaks: Array<{ minQuantity: string; unitPrice: string }>;
};

export type SupplierPartSearchItem = {
  manufacturerName: string;
  /**
   * The supplier's own catalog number: the number every further request to the supplier names
   * (TME's symbol, e.g. `1N4007-DIO`; DigiKey's manufacturer product number).
   */
  catalogNumber: string;
  /**
   * The manufacturer's part number when the supplier gives it (from TME's `manufacturer_symbols`,
   * DigiKey's manufacturer product number); null when it does not. When TME lists several, the one
   * searched for, else the first (the owner, 2026-12-25, #626). A part created from the result
   * takes it as its catalog number (the owner, 2026-12-17, #534).
   */
  manufacturerPartNumber: string | null;
  description: string;
  sourceCategory: string | null;
  sourceAttributes: Array<{
    name: string;
    value: string;
    unit: string | null;
    /** The values TME gives after the first five, which `value` leaves out (#763). */
    furtherValues?: string[];
  }>;
  /** The product's prices when the answer carries them (DigiKey does; TME's search does not). */
  prices?: SupplierItemPrices | null;
  /**
   * The part's lifecycle status when the answer gives one (#630): DigiKey only. TME's status is not
   * read, since it only says whether TME sells the part.
   */
  lifecycleStatus?: PartLifecycleStatus | null;
};

export type SupplierPartSearchPage = {
  items: SupplierPartSearchItem[];
  nextOffset: number | null;
};

export type SupplierPartSearchResult =
  | {
      ok: true;
      page: SupplierPartSearchPage;
    }
  | {
      ok: false;
      error:
        | "missing-credentials"
        | "token-request-failed"
        | "search-request-failed";
    };

export type SupplierPartSearchInput = {
  workspaceId: string;
  query: string;
  limit?: number;
  offset?: number;
};

export type SupplierPartSearchProvider = {
  key: SupplierProviderKey;
  searchParts: (input: SupplierPartSearchInput) => Promise<SupplierPartSearchResult>;
};
