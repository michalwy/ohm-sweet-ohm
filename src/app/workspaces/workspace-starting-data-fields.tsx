import { CURRENCIES } from "@/app/currencies";

const copy = {
  currency: "Primary currency",
  currencyHelp: "Used for valuations and cost tracking. Cannot be changed after creation.",
  preset: "Starting data",
  presetEmpty: "Empty workspace",
  presetEmptyHelp: "Start from scratch with no data.",
  presetPartsOnly: "Demo parts & designs",
  presetPartsOnlyHelp:
    "~250 real parts with categories, attributes, and stock, plus example designs with bills of materials.",
  presetPartsAndOrders: "Demo parts + orders",
  presetPartsAndOrdersHelp: "Everything above, plus shopping lists and purchase orders.",
  presetStarterDictionaries: "Starter dictionaries only",
  presetStarterDictionariesHelp:
    "Categories, attributes, common manufacturers/suppliers, and extra stock units — no parts or stock."
};

/**
 * The part of the workspace creation form that sets up the new workspace: its primary currency and
 * its starting data. The picker's form and the form of a workspace created from the provider's grant
 * (ADR 0045 § 6) share it.
 */
export function WorkspaceStartingDataFields() {
  return (
    <>
      <div className="grid gap-2">
        <label className="text-sm font-medium text-[var(--color-text-secondary)]" htmlFor="workspace-currency">
          {copy.currency}
        </label>
        <select
          id="workspace-currency"
          name="currency"
          required
          defaultValue="EUR"
          className="min-h-11 rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-3 py-2 text-base text-[var(--color-text-primary)] outline-none transition hover:border-[var(--color-border-hover)] focus:border-[var(--color-border-hover)] focus:ring-2 focus:ring-[var(--color-ring)]"
        >
          {CURRENCIES.map((c) => (
            <option key={c.code} value={c.code}>{c.label}</option>
          ))}
        </select>
        <p className="text-xs text-[var(--color-text-muted)]">{copy.currencyHelp}</p>
      </div>
      <fieldset className="grid gap-2">
        <legend className="text-sm font-medium text-[var(--color-text-secondary)]">{copy.preset}</legend>
        {(
          [
            { value: "empty", label: copy.presetEmpty, help: copy.presetEmptyHelp },
            {
              value: "starter-dictionaries",
              label: copy.presetStarterDictionaries,
              help: copy.presetStarterDictionariesHelp
            },
            { value: "parts-only", label: copy.presetPartsOnly, help: copy.presetPartsOnlyHelp },
            { value: "parts-and-orders", label: copy.presetPartsAndOrders, help: copy.presetPartsAndOrdersHelp }
          ] as const
        ).map(({ value, label, help }) => (
          <label
            key={value}
            className="flex cursor-pointer items-start gap-3 rounded-md border border-[var(--color-border)] px-3 py-2.5 transition hover:border-[var(--color-border-hover)] hover:bg-[var(--color-bg-subtle)] has-[:checked]:border-[var(--color-accent)] has-[:checked]:bg-[color-mix(in_srgb,var(--color-accent)_6%,var(--color-bg-elevated))]"
          >
            <input
              className="mt-0.5 shrink-0 accent-[var(--color-accent)]"
              defaultChecked={value === "empty"}
              name="preset"
              type="radio"
              value={value}
            />
            <span className="grid gap-0.5">
              <span className="text-sm font-medium text-[var(--color-text-primary)]">{label}</span>
              <span className="text-xs text-[var(--color-text-muted)]">{help}</span>
            </span>
          </label>
        ))}
      </fieldset>
    </>
  );
}
