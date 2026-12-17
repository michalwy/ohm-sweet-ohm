import "server-only";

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
  catalogNumber: string;
  description: string;
  sourceCategory: string | null;
  sourceAttributes: Array<{
    name: string;
    value: string;
    unit: string | null;
  }>;
  /** The product's prices when the answer carries them (DigiKey does; TME's search does not). */
  prices?: SupplierItemPrices | null;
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
