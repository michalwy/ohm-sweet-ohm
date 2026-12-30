"use client";

import type { ReactNode } from "react";

import { BooleanIndicator } from "@/app/boolean-indicator";
import { BUILD_STATE_BADGE_CLASS } from "@/app/build-state-badge";
import { DateDisplay } from "@/app/date-display";
import { DetailColumns, DetailMessage, type DetailPanelTab } from "@/app/detail-panel";
import { BuildLink, PartLink, PoLink, SlLink } from "@/app/entity-links";
import { MEASURED_QUANTITY_CELL_CLASS } from "@/app/list-column-align";
import { PartSupplierPrices } from "@/app/part-supplier-prices";
import { formatConditionSplit, STOCK_CONDITION_LABELS } from "@/app/stock-condition-copy";
import { StockConditionSelect } from "@/app/stock-condition-select";
import type { PartLifecycleStatus } from "@/lib/partLifecycle";
import type { StockCondition } from "@/lib/stockConditions";
import type { PartBuildAllocationItem, PartProductionBuildItem } from "@/server/builds/builds";
import type { getPartBalancesForWorkspace } from "@/server/inventory/entryActions";
import type { AttributeListItem } from "@/server/parts/attributeMutations";
import type { PartReference, PartsListItem } from "@/server/parts/getParts";
import type { PartPurchaseOrderHistoryItem } from "@/server/purchase-orders/purchaseOrderMutations";
import type { PartShoppingListMembershipItem } from "@/server/shopping-lists/shoppingListMutations";

// The tabs of the parts list's details panel (#801). The page asks for the data, so that every tab can
// show its number of entries; what is in a tab is rendered only while it is the open one.

/** What the tabs take from a query. */
type Loaded<Data> = { data: Data | undefined; isLoading: boolean; isError: boolean };

type PartBalances = Extract<Awaited<ReturnType<typeof getPartBalancesForWorkspace>>, { ok: true }>["data"];

export type PartDetailTabsCopy = {
  detailsTab: string;
  stock: string;
  poHistory: string;
  shoppingLists: string;
  buildsTab: string;
  loadingDetails: string;
  requestFailed: string;
  allStockConditions: string;
  attributes: string;
  available: string;
  avgNetCost: string;
  balance: string;
  buildAllocations: string;
  buildAllocationsColAllocated: string;
  buildAllocationsColBuild: string;
  buildAllocationsColReserved: string;
  buildAllocationsColState: string;
  description: string;
  lifecycle: string;
  locationsAndStock: string;
  minimumStock: string;
  newAttribute: string;
  noAttributes: string;
  noBuilds: string;
  noPurchaseOrders: string;
  noShoppingLists: string;
  noStock: string;
  poHistoryColDate: string;
  poHistoryColOrder: string;
  poHistoryColQty: string;
  poHistoryColStatus: string;
  poHistoryColSupplier: string;
  poHistoryColUnitPriceGross: string;
  poHistoryColUnitPriceNet: string;
  productionBuilds: string;
  productionBuildsColBuild: string;
  productionBuildsColQty: string;
  productionBuildsColState: string;
  replacedBy: string;
  replaces: string;
  slMembershipColList: string;
  slMembershipColNotes: string;
  slMembershipColQty: string;
  stockByCondition: string;
  stockCondition: string;
  lifecycleStatusLabels: Record<PartLifecycleStatus, string>;
  buildStates: Record<string, string>;
};

export type PartDetailTabsInput = {
  copy: PartDetailTabsCopy;
  part: PartsListItem;
  workspaceSlug: string;
  workspaceAttributes: AttributeListItem[];
  primaryCurrency: string;
  canReadInventory: boolean;
  canReadPurchaseOrders: boolean;
  canReadShoppingLists: boolean;
  canReadBuilds: boolean;
  balances: Loaded<PartBalances>;
  locations: Loaded<{ id: string; name: string }[]>;
  /** The condition the stock is narrowed to, kept while the person goes from part to part. */
  chosenStockCondition: StockCondition | "";
  onChooseStockCondition: (condition: StockCondition | "") => void;
  purchaseOrders: Loaded<PartPurchaseOrderHistoryItem[]>;
  shoppingLists: Loaded<PartShoppingListMembershipItem[]>;
  buildAllocations: Loaded<PartBuildAllocationItem[]>;
  productionBuilds: Loaded<PartProductionBuildItem[]>;
};

/** The tabs of one part, only those the person may see: without a permission there is no tab, not an empty one. */
export function getPartDetailTabs(input: PartDetailTabsInput): DetailPanelTab[] {
  const { copy, part, workspaceSlug, primaryCurrency } = input;
  const tabs: DetailPanelTab[] = [
    {
      id: "details",
      label: copy.detailsTab,
      content: (
        <PartDetailsTab
          canSeeBalance={input.canReadInventory && input.canReadPurchaseOrders && input.canReadBuilds}
          copy={copy}
          part={part}
          workspaceAttributes={input.workspaceAttributes}
          workspaceSlug={workspaceSlug}
        />
      )
    }
  ];

  if (input.canReadInventory) {
    tabs.push({
      id: "stock",
      label: copy.stock,
      count: input.balances.data?.balances.filter((row) => Number(row.quantity) !== 0).length,
      content: (
        <PartStockTab
          balances={input.balances}
          chosenCondition={input.chosenStockCondition}
          copy={copy}
          locations={input.locations}
          primaryCurrency={primaryCurrency}
          onChooseCondition={input.onChooseStockCondition}
        />
      )
    });
  }

  if (input.canReadPurchaseOrders) {
    tabs.push({
      id: "purchase-orders",
      label: copy.poHistory,
      ...getRowsTab(copy, input.purchaseOrders, copy.noPurchaseOrders, (rows) => (
        <PartPurchaseOrdersTable copy={copy} primaryCurrency={primaryCurrency} rows={rows} />
      ))
    });
  }

  if (input.canReadShoppingLists) {
    tabs.push({
      id: "shopping-lists",
      label: copy.shoppingLists,
      ...getRowsTab(copy, input.shoppingLists, copy.noShoppingLists, (rows) => (
        <PartShoppingListsTable copy={copy} rows={rows} />
      ))
    });
  }

  if (input.canReadBuilds) {
    const { buildAllocations, productionBuilds } = input;
    tabs.push({
      id: "builds",
      label: copy.buildsTab,
      count:
        buildAllocations.data && productionBuilds.data
          ? buildAllocations.data.length + productionBuilds.data.length
          : undefined,
      content: <PartBuildsTab allocations={buildAllocations} copy={copy} production={productionBuilds} />
    });
  }

  return tabs;
}

/** A tab that is one table: its number of rows, and what stands there while there is none to show. */
function getRowsTab<Row>(
  copy: PartDetailTabsCopy,
  query: Loaded<Row[]>,
  emptyMessage: string,
  renderTable: (rows: Row[]) => ReactNode
): Pick<DetailPanelTab, "count" | "flush" | "content"> {
  const rows = query.isError ? undefined : query.data;

  if (rows && rows.length > 0) {
    return { count: rows.length, flush: true, content: renderTable(rows) };
  }

  return {
    count: rows?.length,
    content: (
      <DetailMessage>{query.isError ? copy.requestFailed : rows ? emptyMessage : copy.loadingDetails}</DetailMessage>
    )
  };
}

function PartDetailsTab({
  canSeeBalance,
  copy,
  part,
  workspaceAttributes,
  workspaceSlug
}: {
  canSeeBalance: boolean;
  copy: PartDetailTabsCopy;
  part: PartsListItem;
  workspaceAttributes: AttributeListItem[];
  workspaceSlug: string;
}) {
  return (
    <>
      {part.description ? (
        <p className="text-sm text-[var(--color-text-secondary)]">
          <span className="font-semibold text-[var(--color-text-primary)]">{copy.description}:</span>{" "}
          {part.description}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-x-8 gap-y-2 empty:hidden">
        {canSeeBalance && part.balanceQuantity !== null ? (
          <p className="text-sm text-[var(--color-text-secondary)]">
            <span className="font-semibold text-[var(--color-text-primary)]">
              {copy.balance}:
            </span>{" "}
            {part.balanceQuantity}
          </p>
        ) : null}
        {part.minimumStock !== null ? (
          <p className="text-sm text-[var(--color-text-secondary)]">
            <span className="font-semibold text-[var(--color-text-primary)]">
              {copy.minimumStock}:
            </span>{" "}
            {part.minimumStock}
          </p>
        ) : null}
        {part.lifecycleStatus !== null ? (
          <p className="text-sm text-[var(--color-text-secondary)]">
            <span className="font-semibold text-[var(--color-text-primary)]">
              {copy.lifecycle}:
            </span>{" "}
            {copy.lifecycleStatusLabels[part.lifecycleStatus]}
          </p>
        ) : null}
        <PartReferenceLinks
          label={copy.replacedBy}
          parts={part.replacedBy ? [part.replacedBy] : []}
        />
        <PartReferenceLinks label={copy.replaces} parts={part.replaces} />
      </div>
      <DetailColumns>
        <section className="grid gap-2">
          <h3 className="text-sm font-semibold text-[var(--color-text-primary)]">
            {copy.attributes}
          </h3>
          {part.attributeValues.length === 0 ? (
            <DetailMessage>{copy.noAttributes}</DetailMessage>
          ) : (
            <div className="overflow-hidden rounded-md border border-[var(--color-border)]">
              <table className="w-full table-fixed text-left text-sm">
                <thead className="bg-[var(--color-bg-subtle)] text-[var(--color-text-secondary)]">
                  <tr>
                    <th className="px-3 py-2 font-semibold">Attribute</th>
                    <th className={`px-3 py-2 font-semibold ${MEASURED_QUANTITY_CELL_CLASS}`}>Value</th>
                  </tr>
                </thead>
                <tbody>
                  {part.attributeValues.map((attributeValue) => {
                    const workspaceAttribute = workspaceAttributes.find(
                      (attribute) =>
                        attribute.id === attributeValue.attributeId
                    );
                    const attributeName =
                      workspaceAttribute?.name ?? copy.newAttribute;

                    return (
                      <tr
                        key={attributeValue.attributeId}
                        className="border-t border-[var(--color-border)]"
                      >
                        <td className="px-3 py-2 text-[var(--color-text-secondary)]">
                          {attributeName}
                        </td>
                        <td className={`px-3 py-2 text-[var(--color-text-primary)] ${MEASURED_QUANTITY_CELL_CLASS}`}>
                          {workspaceAttribute?.type === "BOOLEAN" ? (
                            <BooleanIndicator
                              value={attributeValue.displayValue === "Yes"}
                              label={attributeValue.displayValue}
                            />
                          ) : (
                            attributeValue.displayValue
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>
        <PartSupplierPrices
          key={part.id}
          canWrite
          partId={part.id}
          workspaceSlug={workspaceSlug}
        />
      </DetailColumns>
    </>
  );
}

function PartStockTab({
  balances,
  chosenCondition,
  copy,
  locations,
  primaryCurrency,
  onChooseCondition
}: {
  balances: Loaded<PartBalances>;
  chosenCondition: StockCondition | "";
  copy: PartDetailTabsCopy;
  locations: Loaded<{ id: string; name: string }[]>;
  primaryCurrency: string;
  onChooseCondition: (condition: StockCondition | "") => void;
}) {
  // The part's stock by condition (#627), and the one its locations are narrowed to; a choice made
  // for another part that this one does not hold is no choice.
  const conditions = balances.data?.conditions ?? [];
  const condition = conditions.some((held) => held.condition === chosenCondition) ? chosenCondition : "";
  const locationNameById = new Map((locations.data ?? []).map((location) => [location.id, location.name]));
  const rows = (balances.data?.balances ?? [])
    .map((row) => ({
      locationId: row.locationId,
      locationName: locationNameById.get(row.locationId) ?? row.locationId,
      quantity: condition
        ? (row.conditions.find((held) => held.condition === condition)?.quantity ?? "0")
        : row.quantity,
      split: condition ? null : formatConditionSplit(row.conditions),
      availableQuantity: row.availableQuantity
    }))
    .filter((row) => Number(row.quantity) !== 0)
    .sort((left, right) => left.locationName.localeCompare(right.locationName, "en"));

  return (
    <DetailColumns>
      <section className="grid gap-2">
        <h3 className="text-sm font-semibold text-[var(--color-text-primary)]">
          {copy.locationsAndStock}
        </h3>
        {conditions.length > 1 ? (
          <StockConditionSelect
            ariaLabel={copy.stockCondition}
            className="w-fit rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-2 py-1 text-sm text-[var(--color-text-primary)] outline-none focus:border-[var(--color-border-hover)] focus:ring-2 focus:ring-[var(--color-ring)]"
            conditions={conditions.map((held) => held.condition)}
            onChange={onChooseCondition}
            placeholder={copy.allStockConditions}
            value={condition}
          />
        ) : null}
        {balances.isLoading || locations.isLoading ? (
          <DetailMessage>{copy.loadingDetails}</DetailMessage>
        ) : balances.isError || locations.isError ? (
          <DetailMessage>{copy.requestFailed}</DetailMessage>
        ) : rows.length === 0 ? (
          <DetailMessage>{copy.noStock}</DetailMessage>
        ) : (
          <div className="overflow-hidden rounded-md border border-[var(--color-border)]">
            <table className="w-full table-fixed text-left text-sm">
              <thead className="bg-[var(--color-bg-subtle)] text-[var(--color-text-secondary)]">
                <tr>
                  <th className="px-3 py-2 font-semibold">Location</th>
                  <th className="px-3 py-2 font-semibold">Stock</th>
                  {condition ? null : (
                    <th className="px-3 py-2 font-semibold">{copy.available}</th>
                  )}
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr
                    key={row.locationId}
                    className="border-t border-[var(--color-border)]"
                  >
                    <td className="px-3 py-2 text-[var(--color-text-secondary)]">
                      {row.locationName}
                    </td>
                    <td className="px-3 py-2 font-semibold text-[var(--color-text-primary)]">
                      {row.quantity}
                      {row.split ? (
                        <div className="text-xs font-normal text-[var(--color-text-secondary)]">
                          {row.split}
                        </div>
                      ) : null}
                    </td>
                    {condition ? null : (
                      <td className="px-3 py-2 font-semibold text-[var(--color-text-primary)]">
                        {row.availableQuantity}
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      {conditions.some((held) => held.condition !== "NOT_STATED") ? (
        <section className="grid gap-2">
          <h3 className="text-sm font-semibold text-[var(--color-text-primary)]">{copy.stockByCondition}</h3>
          <div className="overflow-hidden rounded-md border border-[var(--color-border)]">
            <table className="w-full table-fixed text-left text-sm">
              <thead className="bg-[var(--color-bg-subtle)] text-[var(--color-text-secondary)]">
                <tr>
                  <th className="px-3 py-2 font-semibold">{copy.stockCondition}</th>
                  <th className="px-3 py-2 font-semibold">{copy.stock}</th>
                  <th className="px-3 py-2 font-semibold">{copy.avgNetCost}</th>
                </tr>
              </thead>
              <tbody>
                {conditions.map((held) => (
                  <tr key={held.condition} className="border-t border-[var(--color-border)]">
                    <td className="px-3 py-2 text-[var(--color-text-secondary)]">
                      {STOCK_CONDITION_LABELS[held.condition]}
                    </td>
                    <td className="px-3 py-2 font-semibold text-[var(--color-text-primary)]">
                      {held.quantity}
                    </td>
                    <td className="px-3 py-2 tabular-nums text-[var(--color-text-secondary)]">
                      {held.avgNetCost === null ? "—" : `${held.avgNetCost} ${primaryCurrency}`}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}
    </DetailColumns>
  );
}

function PartPurchaseOrdersTable({
  copy,
  primaryCurrency,
  rows
}: {
  copy: PartDetailTabsCopy;
  primaryCurrency: string;
  rows: PartPurchaseOrderHistoryItem[];
}) {
  return (
    <table className="w-full text-left text-sm">
      <thead className="sticky top-0 bg-[var(--color-bg-subtle)] text-[var(--color-text-secondary)]">
        <tr>
          <th className="px-4 py-2 font-semibold">{copy.poHistoryColOrder}</th>
          <th className="px-4 py-2 font-semibold">{copy.poHistoryColSupplier}</th>
          <th className="px-4 py-2 font-semibold">{copy.poHistoryColStatus}</th>
          <th className="px-4 py-2 font-semibold">{copy.poHistoryColDate}</th>
          <th className="px-4 py-2 text-right font-semibold">{copy.poHistoryColQty}</th>
          <th className="px-4 py-2 text-right font-semibold">{copy.poHistoryColUnitPriceNet}</th>
          <th className="px-4 py-2 text-right font-semibold">{copy.poHistoryColUnitPriceGross}</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((entry) => (
          <tr key={`${entry.orderId}`} className="group border-t border-[var(--color-border)] first:border-t-0">
            <td className="px-4 py-2 align-middle font-mono text-xs text-[var(--color-text-secondary)]">
              <PoLink poId={entry.orderId} reference={entry.orderNumber ?? entry.orderId.slice(0, 8)} />
            </td>
            <td className="px-4 py-2 align-middle text-[var(--color-text-secondary)]">
              {entry.supplierName}
            </td>
            <td className="px-4 py-2 align-middle">
              <span className={[
                "inline-block rounded px-1.5 py-0.5 font-mono text-xs font-medium",
                entry.status === "RECEIVED" || entry.status === "CLOSED"
                  ? "bg-green-100 text-green-800"
                  : entry.status === "ORDERED"
                    ? "bg-amber-100 text-amber-800"
                    : "bg-[var(--color-bg-muted)] text-[var(--color-text-secondary)]"
              ].join(" ")}>
                {entry.status}
              </span>
            </td>
            <td className="whitespace-nowrap px-4 py-2 align-middle text-xs text-[var(--color-text-placeholder)]">
              {entry.orderedAt
                ? <DateDisplay value={entry.orderedAt} />
                : "—"}
            </td>
            <td className="px-4 py-2 align-middle text-right tabular-nums text-[var(--color-text-primary)]">
              {entry.quantity}
            </td>
            <td className="px-4 py-2 align-middle text-right tabular-nums text-[var(--color-text-secondary)]">
              {entry.unitPriceNetPrimary != null ? (
                <>
                  <span>{entry.unitPriceNetPrimary} {primaryCurrency}</span>
                  {entry.currency && entry.currency !== primaryCurrency && entry.unitPriceNet != null ? (
                    <p className="text-xs text-[var(--color-text-placeholder)]">{entry.unitPriceNet} {entry.currency}</p>
                  ) : null}
                </>
              ) : entry.unitPriceNet != null ? (
                <span>{entry.unitPriceNet}{entry.currency ? ` ${entry.currency}` : ""}</span>
              ) : "—"}
            </td>
            <td className="px-4 py-2 align-middle text-right tabular-nums text-[var(--color-text-secondary)]">
              {entry.unitPriceGrossPrimary != null ? (
                <>
                  <span>{entry.unitPriceGrossPrimary} {primaryCurrency}</span>
                  {entry.currency && entry.currency !== primaryCurrency && entry.unitPriceGross != null ? (
                    <p className="text-xs text-[var(--color-text-placeholder)]">{entry.unitPriceGross} {entry.currency}</p>
                  ) : null}
                </>
              ) : entry.unitPriceGross != null ? (
                <span>{entry.unitPriceGross}{entry.currency ? ` ${entry.currency}` : ""}</span>
              ) : "—"}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function PartShoppingListsTable({ copy, rows }: { copy: PartDetailTabsCopy; rows: PartShoppingListMembershipItem[] }) {
  return (
    <table className="w-full text-left text-sm">
      <thead className="sticky top-0 bg-[var(--color-bg-subtle)] text-[var(--color-text-secondary)]">
        <tr>
          <th className="px-4 py-2 font-semibold">{copy.slMembershipColList}</th>
          <th className="px-4 py-2 text-right font-semibold">{copy.slMembershipColQty}</th>
          <th className="px-4 py-2 font-semibold">{copy.slMembershipColNotes}</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((entry) => (
          <tr key={entry.shoppingListId} className="group border-t border-[var(--color-border)] first:border-t-0">
            <td className="px-4 py-2 align-middle">
              <SlLink slId={entry.shoppingListId} name={entry.shoppingListName} />
            </td>
            <td className="px-4 py-2 align-middle text-right tabular-nums text-[var(--color-text-primary)]">
              {entry.quantity}
            </td>
            <td className="px-4 py-2 align-middle text-[var(--color-text-muted)]">
              {entry.notes ?? "—"}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function PartBuildsTab({
  allocations,
  copy,
  production
}: {
  allocations: Loaded<PartBuildAllocationItem[]>;
  copy: PartDetailTabsCopy;
  production: Loaded<PartProductionBuildItem[]>;
}) {
  if (allocations.isError || production.isError) {
    return <DetailMessage>{copy.requestFailed}</DetailMessage>;
  }
  if (!allocations.data || !production.data) {
    return <DetailMessage>{copy.loadingDetails}</DetailMessage>;
  }
  if (allocations.data.length === 0 && production.data.length === 0) {
    return <DetailMessage>{copy.noBuilds}</DetailMessage>;
  }

  return (
    <DetailColumns>
      {allocations.data.length > 0 ? (
        <section className="grid gap-2">
          <h3 className="text-sm font-semibold text-[var(--color-text-primary)]">{copy.buildAllocations}</h3>
          <div className="overflow-hidden rounded-md border border-[var(--color-border)]">
          <table className="w-full text-left text-sm">
            <thead className="sticky top-0 bg-[var(--color-bg-subtle)] text-[var(--color-text-secondary)]">
              <tr>
                <th className="px-3 py-2 font-semibold">{copy.buildAllocationsColBuild}</th>
                <th className="px-3 py-2 font-semibold">{copy.buildAllocationsColState}</th>
                <th className="px-3 py-2 text-right font-semibold">{copy.buildAllocationsColAllocated}</th>
                <th className="px-3 py-2 text-right font-semibold">{copy.buildAllocationsColReserved}</th>
              </tr>
            </thead>
            <tbody>
              {allocations.data.map((entry) => (
                <tr key={entry.buildId} className="group border-t border-[var(--color-border)] first:border-t-0">
                  <td className="px-3 py-2 align-middle">
                    <BuildLink
                      buildId={entry.buildId}
                      label={`${entry.designName} r${entry.revisionNumber} ×${entry.targetQuantity}`}
                    />
                  </td>
                  <td className="px-3 py-2 align-middle">
                    <span
                      className={`inline-flex rounded-full px-2 py-0.5 text-xs font-medium ${BUILD_STATE_BADGE_CLASS[entry.state] ?? ""}`}
                    >
                      {copy.buildStates[entry.state] ?? entry.state}
                    </span>
                  </td>
                  <td className="px-3 py-2 align-middle text-right tabular-nums text-[var(--color-text-primary)]">
                    {entry.allocatedQty > 0 ? entry.allocatedQty : "—"}
                  </td>
                  <td className="px-3 py-2 align-middle text-right tabular-nums text-[var(--color-text-primary)]">
                    {entry.reservedQty > 0 ? entry.reservedQty : "—"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          </div>
        </section>
      ) : null}
      {production.data.length > 0 ? (
        <section className="grid gap-2">
          <h3 className="text-sm font-semibold text-[var(--color-text-primary)]">{copy.productionBuilds}</h3>
          <div className="overflow-hidden rounded-md border border-[var(--color-border)]">
          <table className="w-full text-left text-sm">
            <thead className="sticky top-0 bg-[var(--color-bg-subtle)] text-[var(--color-text-secondary)]">
              <tr>
                <th className="px-3 py-2 font-semibold">{copy.productionBuildsColBuild}</th>
                <th className="px-3 py-2 font-semibold">{copy.productionBuildsColState}</th>
                <th className="px-3 py-2 text-right font-semibold">{copy.productionBuildsColQty}</th>
              </tr>
            </thead>
            <tbody>
              {production.data.map((entry) => (
                <tr key={entry.buildId} className="group border-t border-[var(--color-border)] first:border-t-0">
                  <td className="px-3 py-2 align-middle">
                    <BuildLink
                      buildId={entry.buildId}
                      label={`${entry.designName} r${entry.revisionNumber} ×${entry.targetQuantity}`}
                    />
                  </td>
                  <td className="px-3 py-2 align-middle">
                    <span
                      className={`inline-flex rounded-full px-2 py-0.5 text-xs font-medium ${BUILD_STATE_BADGE_CLASS[entry.state] ?? ""}`}
                    >
                      {copy.buildStates[entry.state] ?? entry.state}
                    </span>
                  </td>
                  <td className="px-3 py-2 align-middle text-right tabular-nums text-[var(--color-text-primary)]">
                    {entry.inProductionQty}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          </div>
        </section>
      ) : null}
    </DetailColumns>
  );
}

/** One side of a recorded replacement as links; nothing when there is none. */
function PartReferenceLinks({ label, parts }: { label: string; parts: PartReference[] }) {
  if (parts.length === 0) {
    return null;
  }

  return (
    <div className="flex flex-wrap gap-x-3 gap-y-1 text-sm text-[var(--color-text-secondary)]">
      <span className="font-semibold text-[var(--color-text-primary)]">{label}:</span>
      {parts.map((part) => (
        <span key={part.id} className="group">
          <PartLink name={`${part.manufacturerName} ${part.catalogNumber}`} partId={part.id} />
        </span>
      ))}
    </div>
  );
}
