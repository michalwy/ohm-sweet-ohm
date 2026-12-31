import "server-only";

import { Prisma } from "@/generated/prisma/client";
import { workspaceDb } from "@/server/db/prisma";
import { splitAcDcRating } from "@/server/integrations/acDcRatings";
import type { SupplierCredentials } from "@/server/integrations/credentialEncryption";
import { readSupplierCredentials, saveSupplierCredentials } from "@/server/integrations/supplierCredentials";
import type {
  SupplierItemPrices,
  SupplierPartSearchInput,
  SupplierPartSearchItem,
  SupplierPartSearchProvider,
  SupplierPartSearchResult
} from "@/server/integrations/types";
import { reportError } from "@/server/telemetry/telemetry";

const TME_TOKEN_ENDPOINT = "https://api.tme.eu/auth/token";
const TME_SEARCH_ENDPOINT = "https://api.tme.eu/products/search";
const TME_CATEGORY_LIST_ENDPOINT = "https://api.tme.eu/products/categories/list";
const TME_PRODUCT_DATA_ENDPOINT = "https://api.tme.eu/products/data";
/** TME answers `/products/data` for at most 50 symbols at once. */
const TME_PRODUCT_DATA_MAX_SYMBOLS = 50;
const TME_CATEGORY_CACHE_TTL_MS = 10 * 24 * 60 * 60 * 1000;
const TME_DEFAULT_COUNTRY = "PL";
/** A shorter phrase is not searched for: the answer is empty and nothing is sent. */
export const TME_MIN_SEARCH_LENGTH = 2;

type TmeTokenResponse = {
  access_token?: string;
};

type TmeSearchResponse = {
  status?: string;
  data?: {
    products?: unknown[] | { elements?: unknown[] };
    items?: unknown[];
    results?: unknown[];
    total?: number;
    count?: number;
    counters?: {
      total?: number;
    };
    parameters?: {
      elements?: unknown[];
    } | unknown[];
  };
  products?: unknown[];
  items?: unknown[];
  results?: unknown[];
  total?: number;
  count?: number;
};

/** The workspace's TME credentials as entered; null when none are stored or they cannot be read. */
export async function getWorkspaceTmeIntegration(workspaceId: string): Promise<SupplierCredentials | null> {
  return (await readSupplierCredentials(workspaceId, "TME")).credentials;
}

export async function upsertWorkspaceTmeIntegration(input: {
  workspaceId: string;
  clientId: string;
  clientSecret: string;
}): Promise<void> {
  await saveSupplierCredentials({ ...input, provider: "TME" });
}

export async function searchTmeParts(
  input: SupplierPartSearchInput
): Promise<SupplierPartSearchResult> {
  const normalizedQuery = input.query.trim();
  const pageSize = Math.max(1, Math.min(input.limit ?? 8, 50));
  const offset = Math.max(0, input.offset ?? 0);
  const page = Math.floor(offset / pageSize) + 1;

  if (normalizedQuery.length < TME_MIN_SEARCH_LENGTH) {
    return {
      ok: true,
      page: {
        items: [],
        nextOffset: null
      }
    };
  }

  const config = await getWorkspaceTmeIntegration(input.workspaceId);

  if (!config) {
    return { ok: false, error: "missing-credentials" };
  }

  const token = await fetchTmeAccessToken(config.clientId, config.clientSecret);

  if (!token) {
    return { ok: false, error: "token-request-failed" };
  }

  const searchParams = new URLSearchParams();
  searchParams.set("country", TME_DEFAULT_COUNTRY);
  searchParams.set("phrase", normalizedQuery);
  searchParams.set("limit", String(pageSize));
  searchParams.set("page", String(page));
  searchParams.append("scope[]", "products");
  searchParams.append("scope[]", "parameters");
  searchParams.append("scope[]", "counters");

  const response = await fetch(`${TME_SEARCH_ENDPOINT}?${searchParams.toString()}`, {
    method: "GET",
    headers: {
      Authorization: `Bearer ${token}`,
      "Accept-Language": "en"
    },
    cache: "no-store"
  });

  if (!response.ok) {
    return { ok: false, error: "search-request-failed" };
  }

  const payload = (await response.json()) as TmeSearchResponse;
  if (payload.status && payload.status !== "OK") {
    return { ok: false, error: "search-request-failed" };
  }

  const categoryPathById = await getOrRefreshTmeCategoryPathById({
    workspaceId: input.workspaceId,
    token,
    country: TME_DEFAULT_COUNTRY
  });

  const products = getSearchProducts(payload);
  const total = getSearchTotal(payload);
  // The search's `parameters` scope is TME's filter panel: the parameters of every product the
  // phrase matches, not of the products on this page (#533). It describes a product only when the
  // search matched exactly one; otherwise a result carries only the parameters of its own record.
  const sharedSourceAttributes = searchMatchedOneProduct({
    productCount: products.length,
    total,
    offset,
    pageSize
  })
    ? extractSharedSourceAttributes(payload)
    : [];

  const mapped = products
    .map((product) =>
      mapTmeProduct(product, normalizedQuery, categoryPathById, sharedSourceAttributes)
    )
    .filter((item): item is SupplierPartSearchItem => item !== null);

  const nextOffset =
    total !== null
      ? offset + mapped.length < total
        ? offset + mapped.length
        : null
      : mapped.length === pageSize
        ? offset + mapped.length
        : null;

  return {
    ok: true,
    page: {
      items: mapped,
      nextOffset
    }
  };
}

export const tmePartSearchProvider: SupplierPartSearchProvider = {
  key: "tme",
  searchParts: searchTmeParts
};

export async function fetchTmeProductParameters(input: {
  workspaceId: string;
  symbol: string;
  country?: string;
}) {
  const symbol = input.symbol.trim();
  if (!symbol) {
    return [] as SupplierPartSearchItem["sourceAttributes"];
  }

  const config = await getWorkspaceTmeIntegration(input.workspaceId);
  if (!config) {
    return [] as SupplierPartSearchItem["sourceAttributes"];
  }

  const token = await fetchTmeAccessToken(config.clientId, config.clientSecret);
  if (!token) {
    return [] as SupplierPartSearchItem["sourceAttributes"];
  }

  const params = new URLSearchParams();
  params.set("country", input.country ?? TME_DEFAULT_COUNTRY);
  params.append("symbols[]", symbol);

  const response = await fetch(`https://api.tme.eu/products/parameters?${params.toString()}`, {
    method: "GET",
    headers: {
      Authorization: `Bearer ${token}`,
      "Accept-Language": "en"
    },
    cache: "no-store"
  });

  if (!response.ok) {
    return [] as SupplierPartSearchItem["sourceAttributes"];
  }

  const payload = (await response.json()) as {
    status?: string;
    data?: {
      elements?: Array<{
        symbol?: string;
        parameters?: {
          elements?: unknown[];
        };
      }>;
    };
  };

  if (payload.status && payload.status !== "OK") {
    return [] as SupplierPartSearchItem["sourceAttributes"];
  }

  const element = payload.data?.elements?.find(
    (item) => typeof item.symbol === "string" && item.symbol.trim() === symbol
  );
  const parameterRows = Array.isArray(element?.parameters?.elements)
    ? element.parameters.elements
    : [];

  return mapParameterRowsToSourceAttributes(parameterRows);
}

/**
 * TME's prices for its products (#483): `GET /products/data` with `scope[]=prices` for the given
 * TME symbols (at most 50), in the country the search uses and TME's default currency for it.
 * Answers each symbol's net quantity breaks (`data.elements[].prices.elements[]`: `amount`,
 * `price`) with the currency TME names and the symbol as the supplier SKU; a symbol TME does not
 * price is left out. TME answers net or gross prices, by the account the credentials belong to, so
 * each product's `prices.type` is read and a gross price is taken without the tax `prices.tax.rate`
 * names (#875); a product priced without saying which, or gross without a usable rate, is null:
 * nothing may be saved for it. Sent only by `supplierPrices.ts` under the owner's rules (#421,
 * #483, #871). Never throws: no credentials, a failed request or an unexpected answer give an
 * empty map.
 */
export async function fetchTmeProductPrices(input: {
  workspaceId: string;
  symbols: string[];
}): Promise<Map<string, SupplierItemPrices | null>> {
  const prices = new Map<string, SupplierItemPrices | null>();
  const symbols = [...new Set(input.symbols.map((symbol) => symbol.trim()).filter(Boolean))].slice(
    0,
    TME_PRODUCT_DATA_MAX_SYMBOLS
  );

  if (symbols.length === 0) {
    return prices;
  }

  try {
    const config = await getWorkspaceTmeIntegration(input.workspaceId);
    if (!config) {
      return prices;
    }

    const token = await fetchTmeAccessToken(config.clientId, config.clientSecret);
    if (!token) {
      return prices;
    }

    const params = new URLSearchParams();
    params.set("country", TME_DEFAULT_COUNTRY);
    params.append("scope[]", "prices");
    for (const symbol of symbols) {
      params.append("symbols[]", symbol);
    }

    const response = await fetch(`${TME_PRODUCT_DATA_ENDPOINT}?${params.toString()}`, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${token}`,
        "Accept-Language": "en"
      },
      cache: "no-store"
    });

    if (!response.ok) {
      return prices;
    }

    const payload = (await response.json()) as {
      status?: string;
      data?: { currency?: unknown; elements?: unknown[] };
    };

    if (payload.status && payload.status !== "OK") {
      return prices;
    }

    const wanted = new Map(symbols.map((symbol) => [symbol.toLowerCase(), symbol]));
    let unknownKinds = 0;

    for (const element of Array.isArray(payload.data?.elements) ? payload.data.elements : []) {
      const parsed = parseTmeProductPrices(element, payload.data?.currency);
      const symbol = parsed && wanted.get(parsed.symbol.toLowerCase());

      if (!parsed || !symbol) {
        continue;
      }

      if (parsed.breaks === null) {
        unknownKinds += 1;
        prices.set(symbol, null);
      } else {
        prices.set(symbol, { currency: parsed.currency, supplierSku: parsed.symbol, breaks: parsed.breaks });
      }
    }

    if (unknownKinds > 0) {
      const error = new Error("TME answered prices without saying whether they are net or gross, or at what tax rate");
      console.error("[tme] Prices not saved:", error.message);
      reportError(error);
    }
  } catch (error) {
    console.error("[tme] Asking TME for prices failed:", error);
    reportError(error);
  }

  return prices;
}

/** One product's prices, net; `breaks` is null when the answer does not say how to get net ones. */
function parseTmeProductPrices(element: unknown, fallbackCurrency: unknown) {
  if (typeof element !== "object" || element === null) {
    return null;
  }

  const record = element as Record<string, unknown>;
  const symbol = getStringValue(record, "symbol", "Symbol");
  const priceBlock =
    typeof record.prices === "object" && record.prices !== null
      ? (record.prices as Record<string, unknown>)
      : null;
  const currencyValue = priceBlock?.currency ?? record.currency ?? fallbackCurrency;
  const currency = typeof currencyValue === "string" ? currencyValue.trim().toUpperCase() : "";
  const rows = Array.isArray(priceBlock?.elements) ? priceBlock.elements : [];

  if (!symbol || !/^[A-Z]{3}$/.test(currency)) {
    return null;
  }

  const toNet = netPriceReader(priceBlock);
  const breaks: SupplierItemPrices["breaks"] = [];
  const seen = new Set<number>();

  for (const row of rows) {
    if (typeof row !== "object" || row === null) {
      continue;
    }

    const amount = Number((row as Record<string, unknown>).amount);
    const price = Number((row as Record<string, unknown>).price);

    if (!Number.isFinite(amount) || amount <= 0 || !Number.isFinite(price) || price < 0 || seen.has(amount)) {
      continue;
    }

    seen.add(amount);
    breaks.push({ minQuantity: String(amount), unitPrice: toNet ? toNet(price) : "" });
  }

  breaks.sort((a, b) => Number(a.minQuantity) - Number(b.minQuantity));

  return breaks.length > 0 ? { symbol, currency, breaks: toNet ? breaks : null } : null;
}

/**
 * How a product's prices become net (#875), from what its `prices` say: `type` is `NET` or `GROSS`,
 * `tax.rate` the percentage a gross price includes (a number, or a number as text). Null when they do
 * not say it: neither the kind nor the rate is ever assumed.
 */
function netPriceReader(priceBlock: Record<string, unknown> | null): ((price: number) => string) | null {
  const type = typeof priceBlock?.type === "string" ? priceBlock.type.trim().toUpperCase() : "";

  if (type === "NET") {
    return (price) => String(price);
  }

  const rate = priceBlock ? toNumber(getNestedValue(priceBlock, "tax.rate")) : null;

  if (type !== "GROSS" || rate === null || rate < 0) {
    return null;
  }

  // To the 4 decimals a price is kept with.
  return (price) => new Prisma.Decimal(price).times(100).div(new Prisma.Decimal(100).plus(rate)).toDecimalPlaces(4).toFixed();
}

async function fetchTmeAccessToken(clientId: string, clientSecret: string) {
  const basicAuth = Buffer.from(`${clientId}:${clientSecret}`, "utf8").toString("base64");

  const response = await fetch(TME_TOKEN_ENDPOINT, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Authorization: `Basic ${basicAuth}`
    },
    body: new URLSearchParams({
      grant_type: "client_credentials"
    }),
    cache: "no-store"
  });

  if (!response.ok) {
    return null;
  }

  const payload = (await response.json()) as TmeTokenResponse;
  return payload.access_token ?? null;
}

function mapTmeProduct(
  product: unknown,
  query: string,
  categoryPathById: Map<number, string>,
  sharedSourceAttributes: SupplierPartSearchItem["sourceAttributes"]
): SupplierPartSearchItem | null {
  if (typeof product !== "object" || product === null) {
    return null;
  }

  const record = product as Record<string, unknown>;
  const manufacturerName =
    getStringValue(
      record,
      "Producer",
      "producer",
      "Manufacturer",
      "manufacturer",
      "ProducerName",
      "producerName"
    ) ??
    getStringPathValue(
      record,
      "producer.name",
      "manufacturer.name",
      "brand.name"
    ) ??
    findStringByAnyKey(record, ["producer", "manufacturer", "brand"]);
  const catalogNumber =
    getStringValue(
      record,
      "Symbol",
      "symbol",
      "OriginalSymbol",
      "originalSymbol",
      "ProductSymbol",
      "productSymbol",
      "PartNumber",
      "partNumber"
    ) ??
    getStringPathValue(record, "product.symbol", "product.partNumber") ??
    findStringByAnyKey(record, ["symbol", "partnumber", "catalog"]);
  const manufacturerPartNumber = selectManufacturerPartNumber(record.manufacturer_symbols, query);
  const description =
    getStringValue(
      record,
      "Description",
      "description",
      "ProductInformation",
      "name",
      "ProductName",
      "productName"
    ) ??
    getStringPathValue(record, "product.description", "product.name") ??
    catalogNumber;

  if (!manufacturerName || !catalogNumber) {
    return null;
  }

  const productSourceAttributes = extractSourceAttributes(record);

  return {
    manufacturerName,
    catalogNumber,
    manufacturerPartNumber,
    description: description ?? catalogNumber,
    sourceCategory: getSourceCategoryPath(record, categoryPathById),
    sourceAttributes:
      productSourceAttributes.length > 0
        ? productSourceAttributes
        : sharedSourceAttributes
  };
}

/**
 * The manufacturer's part number of a TME product (#626): TME lists them in `manufacturer_symbols`,
 * none, one or several (`ERA6AEB5361V`, `ERA-6AEB5361V`). Of several it is the one searched for,
 * whatever its letter case, else the first (the owner, 2026-12-25, #626); null when there is none.
 */
function selectManufacturerPartNumber(symbols: unknown, query: string): string | null {
  const numbers = (Array.isArray(symbols) ? symbols : [])
    .filter((symbol): symbol is string => typeof symbol === "string")
    .map((symbol) => symbol.trim())
    .filter(Boolean);
  const wanted = query.toLocaleLowerCase("en");

  return numbers.find((number) => number.toLocaleLowerCase("en") === wanted) ?? numbers[0] ?? null;
}

function getStringValue(source: Record<string, unknown>, ...keys: string[]) {
  for (const key of keys) {
    const value = source[key];
    if (typeof value === "string") {
      const trimmed = value.trim();
      if (trimmed.length > 0) {
        return trimmed;
      }
    }
  }

  return null;
}

function getStringPathValue(
  source: Record<string, unknown>,
  ...paths: string[]
): string | null {
  for (const path of paths) {
    const value = getNestedValue(source, path);
    if (typeof value === "string") {
      const trimmed = value.trim();
      if (trimmed.length > 0) {
        return trimmed;
      }
    }
  }

  return null;
}

function getNestedValue(source: Record<string, unknown>, path: string): unknown {
  const segments = path.split(".");
  let current: unknown = source;

  for (const segment of segments) {
    if (typeof current !== "object" || current === null) {
      return null;
    }

    current = (current as Record<string, unknown>)[segment];
  }

  return current;
}

function findStringByAnyKey(
  source: Record<string, unknown>,
  keyIncludes: string[]
): string | null {
  for (const [key, value] of Object.entries(source)) {
    const normalizedKey = key.toLocaleLowerCase("en");
    if (!keyIncludes.some((keyword) => normalizedKey.includes(keyword))) {
      continue;
    }

    if (typeof value === "string") {
      const trimmed = value.trim();
      if (trimmed.length > 0) {
        return trimmed;
      }
    }
  }

  return null;
}

function getSearchProducts(payload: TmeSearchResponse) {
  const productsElements =
    typeof payload.data?.products === "object" &&
    payload.data?.products !== null &&
    Array.isArray((payload.data.products as { elements?: unknown[] }).elements)
      ? (payload.data.products as { elements?: unknown[] }).elements
      : null;

  const candidates = [
    productsElements,
    payload.data?.products,
    payload.data?.items,
    payload.data?.results,
    payload.products,
    payload.items,
    payload.results
  ];

  for (const candidate of candidates) {
    if (Array.isArray(candidate)) {
      return candidate;
    }
  }

  return [];
}

/**
 * Whether a TME search matched exactly one product, so that the search's `parameters` (aggregated
 * over every matched product) are that product's own (#533). Without a total, a first page with a
 * single product and room for more is the whole result.
 */
function searchMatchedOneProduct(input: {
  productCount: number;
  total: number | null;
  offset: number;
  pageSize: number;
}) {
  if (input.productCount !== 1) {
    return false;
  }

  if (input.total !== null) {
    return input.total === 1;
  }

  return input.offset === 0 && input.productCount < input.pageSize;
}

function getSearchTotal(payload: TmeSearchResponse): number | null {
  const candidates = [
    payload.data?.counters?.total,
    payload.data?.total,
    payload.total,
    payload.data?.count,
    payload.count
  ];

  for (const candidate of candidates) {
    if (typeof candidate === "number" && Number.isFinite(candidate) && candidate >= 0) {
      return candidate;
    }
  }

  return null;
}

function extractSourceAttributes(source: Record<string, unknown>) {
  const parametersCandidates = [
    getNestedValue(source, "Parameters"),
    getNestedValue(source, "parameters"),
    getNestedValue(source, "ProductParameters"),
    getNestedValue(source, "productParameters")
  ];

  const parameters = parametersCandidates.find((candidate) => Array.isArray(candidate));
  if (!Array.isArray(parameters)) {
    return [];
  }

  const result: SupplierPartSearchItem["sourceAttributes"] = [];

  for (const item of parameters) {
    if (typeof item !== "object" || item === null) {
      continue;
    }

    const record = item as Record<string, unknown>;
    const name =
      getStringValue(record, "Name", "name", "ParameterName", "parameterName") ?? null;
    const value =
      getStringValue(record, "Value", "value", "ParameterValue", "parameterValue") ?? null;
    const unit =
      getStringValue(record, "Unit", "unit", "UnitSymbol", "unitSymbol") ?? null;

    if (!name || !value) {
      continue;
    }

    result.push(...splitAcDcRating({ name, value, unit }));
  }

  return result;
}

function extractSharedSourceAttributes(payload: TmeSearchResponse) {
  const parameterCandidates = [
    Array.isArray(payload.data?.parameters)
      ? payload.data?.parameters
      : Array.isArray(payload.data?.parameters?.elements)
        ? payload.data?.parameters.elements
        : null
  ];
  const parameters = parameterCandidates.find((candidate) => Array.isArray(candidate));
  if (!Array.isArray(parameters)) {
    return [];
  }

  return mapParameterRowsToSourceAttributes(parameters);
}

function mapParameterRowsToSourceAttributes(rows: unknown[]) {
  const sourceAttributes: SupplierPartSearchItem["sourceAttributes"] = [];

  for (const parameter of rows) {
    if (typeof parameter !== "object" || parameter === null) {
      continue;
    }

    const record = parameter as Record<string, unknown>;
    const parameterName =
      getStringValue(record, "name", "Name", "parameterName", "ParameterName") ??
      null;
    const values = Array.isArray(record.values) ? record.values : [];

    if (!parameterName || values.length === 0) {
      continue;
    }

    const joinedValues = values
      .map((valueEntry) => {
        if (typeof valueEntry !== "object" || valueEntry === null) {
          return null;
        }

        const valueRecord = valueEntry as Record<string, unknown>;
        return getStringValue(valueRecord, "value", "Value");
      })
      .filter((value): value is string => Boolean(value));

    if (joinedValues.length === 0) {
      continue;
    }

    // The text keeps the first five, which stored matchings know; the others are given beside it, for
    // an attribute that takes them all (#763).
    const furtherValues = joinedValues.slice(5);

    sourceAttributes.push(
      ...splitAcDcRating({
        name: parameterName,
        value: joinedValues.slice(0, 5).join(", "),
        unit: null,
        ...(furtherValues.length > 0 ? { furtherValues } : {})
      })
    );
  }

  return sourceAttributes;
}

async function getOrRefreshTmeCategoryPathById(input: {
  workspaceId: string;
  token: string;
  country: string;
}) {
  const cached = await workspaceDb(input.workspaceId).workspaceTmeCategoryCache.findUnique({
    where: {
      workspaceId_country: {
        workspaceId: input.workspaceId,
        country: input.country
      }
    },
    select: {
      categoriesJson: true,
      fetchedAt: true
    }
  });

  const now = Date.now();
  const isFresh =
    cached &&
    now - cached.fetchedAt.getTime() < TME_CATEGORY_CACHE_TTL_MS;

  if (isFresh) {
    return buildCategoryPathMap(cached.categoriesJson);
  }

  const refreshed = await fetchTmeCategoryList({
    token: input.token,
    country: input.country
  });

  if (refreshed.length > 0) {
    await workspaceDb(input.workspaceId).workspaceTmeCategoryCache.upsert({
      where: {
        workspaceId_country: {
          workspaceId: input.workspaceId,
          country: input.country
        }
      },
      create: {
        workspaceId: input.workspaceId,
        country: input.country,
        categoriesJson: refreshed as Prisma.InputJsonValue,
        fetchedAt: new Date()
      },
      update: {
        categoriesJson: refreshed as Prisma.InputJsonValue,
        fetchedAt: new Date()
      }
    });

    return buildCategoryPathMap(refreshed);
  }

  if (cached) {
    return buildCategoryPathMap(cached.categoriesJson);
  }

  return new Map<number, string>();
}

async function fetchTmeCategoryList(input: { token: string; country: string }) {
  const params = new URLSearchParams();
  params.set("country", input.country);

  const response = await fetch(`${TME_CATEGORY_LIST_ENDPOINT}?${params.toString()}`, {
    method: "GET",
    headers: {
      Authorization: `Bearer ${input.token}`,
      "Accept-Language": "en"
    },
    cache: "no-store"
  });

  if (!response.ok) {
    return [];
  }

  const payload = (await response.json()) as {
    status?: string;
    data?: { elements?: unknown[] };
  };

  if (payload.status && payload.status !== "OK") {
    return [];
  }

  return Array.isArray(payload.data?.elements) ? payload.data.elements : [];
}

function buildCategoryPathMap(categoriesJson: unknown) {
  if (!Array.isArray(categoriesJson)) {
    return new Map<number, string>();
  }

  const rows = categoriesJson
    .map((entry) => {
      if (typeof entry !== "object" || entry === null) {
        return null;
      }

      const record = entry as Record<string, unknown>;
      const id = toNumber(record.id);
      const parentId = toNumber(record.parent_id);
      const name = getStringValue(record, "name", "Name") ?? "";

      if (id === null) {
        return null;
      }

      return {
        id,
        parentId,
        name
      };
    })
    .filter((row): row is { id: number; parentId: number | null; name: string } => row !== null);

  const rowById = new Map<number, { id: number; parentId: number | null; name: string }>();
  for (const row of rows) {
    rowById.set(row.id, row);
  }

  const pathById = new Map<number, string>();

  function resolvePath(categoryId: number, depth: number): string {
    if (depth > 32) {
      return "";
    }

    const cached = pathById.get(categoryId);
    if (cached !== undefined) {
      return cached;
    }

    const node = rowById.get(categoryId);
    if (!node) {
      return "";
    }

    const parentPath =
      node.parentId !== null && node.parentId !== node.id
        ? resolvePath(node.parentId, depth + 1)
        : "";
    const ownName = node.name.trim();
    const fullPath =
      parentPath && ownName
        ? `${parentPath} > ${ownName}`
        : ownName || parentPath;

    pathById.set(categoryId, fullPath);
    return fullPath;
  }

  for (const row of rows) {
    resolvePath(row.id, 0);
  }

  return pathById;
}

function getSourceCategoryPath(
  product: Record<string, unknown>,
  categoryPathById: Map<number, string>
) {
  const rawCategory = getNestedValue(product, "category") ?? getNestedValue(product, "Category");

  if (typeof rawCategory === "object" && rawCategory !== null) {
    const category = rawCategory as Record<string, unknown>;
    const categoryId = toNumber(category.id);
    if (categoryId !== null) {
      const path = categoryPathById.get(categoryId);
      if (path) {
        return path;
      }
    }

    const fallbackName = getStringValue(category, "name", "Name");
    if (fallbackName) {
      return fallbackName;
    }
  }

  return (
    getStringPathValue(product, "Category.Name", "category.name", "CategoryName", "categoryName") ??
    null
  );
}

function toNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }

  if (typeof value === "string" && value.trim().length > 0) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) {
      return parsed;
    }
  }

  return null;
}
