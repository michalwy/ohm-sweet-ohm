// Isomorphic: where a part can be looked at in DigiKey's or TME's shop (#876), worked out from the number
// stored with its price. Nothing is asked of the supplier: a link is only opened by the person.

/** The numbers TME's product address is known to take as they are, its slashes written as `_`. */
const TME_PLAIN_SYMBOL = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/;

/**
 * TME's page of one product: `/details/1n5817-e3_54/` for the symbol `1N5817-E3/54`. The site for Poland, as
 * the prices are. A symbol with any other character is looked up in the catalogue's search instead.
 */
function tmePage(symbol: string) {
  return TME_PLAIN_SYMBOL.test(symbol)
    ? `https://www.tme.eu/pl/details/${symbol.toLowerCase().replaceAll("/", "_")}/`
    : `https://www.tme.eu/pl/katalog/?search=${encodeURIComponent(symbol)}`;
}

/** DigiKey's product address needs an id that is not stored, so this is its search for the number. */
function digikeyPage(number: string) {
  return `https://www.digikey.com/en/products/result?keywords=${encodeURIComponent(number)}`;
}

/**
 * The page of a supplier's catalog number; null without a number and for any other supplier. A price typed in
 * by hand counts by its supplier's name, the one OSO gives the organization it saves DigiKey's or TME's to.
 */
export function supplierProductPage({
  source,
  supplierName,
  supplierSku
}: {
  source: "MANUAL" | "DIGIKEY" | "TME";
  supplierName: string;
  supplierSku: string | null;
}): string | null {
  const number = supplierSku?.trim();
  if (!number) return null;

  const supplier = source === "MANUAL" ? supplierName.trim().toUpperCase() : source;
  if (supplier === "TME") return tmePage(number);
  if (supplier === "DIGIKEY") return digikeyPage(number);
  return null;
}
