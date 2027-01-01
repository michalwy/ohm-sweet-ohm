import { useState } from "react";

import { DateTimeDisplay } from "@/app/date-display";
import { supplierProductPage } from "@/lib/supplierProductPage";
import type { PartSupplierPriceEntry } from "@/server/parts/supplierPrices";

/**
 * The table of a part's supplier prices (#675): each price break on its own row, the quantity on the
 * left and the price on the right. The currency is named once: in the column heading when every
 * supplier uses the same one, otherwise above each supplier's breaks. A long list shows its first
 * breaks and opens the rest on demand (#682). DigiKey's and TME's catalog number leads to the part in their
 * shop (#876).
 */

const copy = {
  supplier: "Supplier",
  breaks: "Price breaks",
  recorded: "Recorded",
  edit: "Edit",
  opensSupplier: "opens the supplier's page in a new tab",
  manual: "typed in",
  fromQuantity: "From quantity",
  unitPrice: "Unit price",
  showMore: (hidden: number) => `Show ${hidden} more`,
  showLess: "Show less"
};

const COLLAPSED_BREAKS = 3;

export function SupplierPriceTable({
  prices,
  canWrite,
  onEdit
}: {
  prices: PartSupplierPriceEntry[];
  canWrite: boolean;
  onEdit: (entry: PartSupplierPriceEntry) => void;
}) {
  const sharedCurrency = prices.every((entry) => entry.currency === prices[0]?.currency)
    ? prices[0]?.currency
    : undefined;

  return (
    <div className="overflow-hidden rounded-md border border-[var(--color-border)]">
      <table className="w-full table-fixed text-left text-sm">
        <thead className="bg-[var(--color-bg-subtle)] text-[var(--color-text-secondary)]">
          <tr>
            <th className="px-3 py-2 font-semibold">{copy.supplier}</th>
            <th className="px-3 py-2 font-semibold">
              {sharedCurrency ? `${copy.breaks} (${sharedCurrency})` : copy.breaks}
            </th>
            <th className="px-3 py-2 font-semibold">{copy.recorded}</th>
          </tr>
        </thead>
        <tbody>
          {prices.map((entry) => (
            <tr className="border-t border-[var(--color-border)] align-top" key={entry.id}>
              <td className="px-3 py-2 text-[var(--color-text-secondary)]">
                {entry.supplierName}
                <SupplierNumber entry={entry} />
                {canWrite ? (
                  <button
                    className="block text-xs text-[var(--color-action-primary)] hover:underline"
                    type="button"
                    onClick={() => onEdit(entry)}
                  >
                    {copy.edit}
                  </button>
                ) : null}
              </td>
              <td className="px-3 py-2 text-[var(--color-text-primary)]">
                <PriceBreaks currency={sharedCurrency ? null : entry.currency} breaks={entry.breaks} />
              </td>
              <td className="px-3 py-2 text-[var(--color-text-secondary)]">
                <DateTimeDisplay relative value={entry.recordedAt} />
                {entry.source === "MANUAL" ? (
                  <span className="block text-xs text-[var(--color-text-muted)]">{copy.manual}</span>
                ) : null}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** The supplier's catalog number, a link where its page is known. That page is not told where the click came from. */
function SupplierNumber({ entry }: { entry: PartSupplierPriceEntry }) {
  if (!entry.supplierSku) return null;

  const page = supplierProductPage(entry);
  if (!page) {
    return <span className="block text-xs text-[var(--color-text-muted)]">{entry.supplierSku}</span>;
  }

  return (
    <span className="block text-xs">
      <a
        className="break-words text-[var(--color-accent)] underline-offset-2 hover:underline"
        href={page}
        rel="noopener noreferrer"
        target="_blank"
        title={page}
      >
        {entry.supplierSku}
        <span aria-hidden="true"> ↗</span>
        <span className="sr-only"> ({copy.opensSupplier})</span>
      </a>
    </span>
  );
}

/** One supplier's breaks; `currency` is given when the column heading does not name it. */
function PriceBreaks({
  breaks,
  currency
}: {
  breaks: PartSupplierPriceEntry["breaks"];
  currency: string | null;
}) {
  const [expanded, setExpanded] = useState(false);
  // Hiding a single break would save no room: the button takes its row.
  const collapsible = breaks.length > COLLAPSED_BREAKS + 1;
  const shown = collapsible && !expanded ? breaks.slice(0, COLLAPSED_BREAKS) : breaks;

  return (
    <>
      <table className="w-full max-w-36 whitespace-nowrap tabular-nums">
        <thead data-plain-header className={currency ? "text-xs text-[var(--color-text-muted)]" : "sr-only"}>
          <tr>
            <th className="font-normal">
              <span className="sr-only">{copy.fromQuantity}</span>
            </th>
            <th className="text-right font-normal">
              <span className="sr-only">{copy.unitPrice} </span>
              {currency}
            </th>
          </tr>
        </thead>
        <tbody>
          {shown.map((row) => (
            <tr key={row.minQuantity}>
              <td className="pr-3">{row.minQuantity}+</td>
              <td className="text-right">{row.unitPrice}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {collapsible ? (
        <button
          aria-expanded={expanded}
          className="text-xs text-[var(--color-action-primary)] hover:underline"
          type="button"
          onClick={() => setExpanded((current) => !current)}
        >
          {expanded ? copy.showLess : copy.showMore(breaks.length - COLLAPSED_BREAKS)}
        </button>
      ) : null}
    </>
  );
}
