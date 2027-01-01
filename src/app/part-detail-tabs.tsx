"use client";

import { BooleanIndicator } from "@/app/boolean-indicator";
import { DateDisplay } from "@/app/date-display";
import { DetailColumns, DetailMessage, type DetailPanelTab } from "@/app/detail-panel";
import { BuildStateBadge, DetailFact, getRowsTab, ProductionBuildsTable, type Loaded } from "@/app/detail-tab-content";
import { BuildLink, PartLink, PoLink, SlLink } from "@/app/entity-links";
import { InnerList, type InnerListColumn } from "@/app/inner-list";
import { sortableNumber } from "@/app/inner-list-layout";
import { PartSupplierPrices } from "@/app/part-supplier-prices";
import { formatConditionSplit, STOCK_CONDITION_LABELS } from "@/app/stock-condition-copy";
import { StockConditionSelect } from "@/app/stock-condition-select";
import type { PartLifecycleStatus } from "@/lib/partLifecycle";
import type { StockCondition } from "@/lib/stockConditions";
import { describeBuild } from "@/lib/designParameterValues";
import type { PartBuildAllocationItem, PartProductionBuildItem } from "@/server/builds/builds";
import type { getPartBalancesForWorkspace } from "@/server/inventory/entryActions";
import type { AttributeListItem } from "@/server/parts/attributeMutations";
import type { PartReference, PartsListItem } from "@/server/parts/getParts";
import type { PartPurchaseOrderHistoryItem } from "@/server/purchase-orders/purchaseOrderMutations";
import type { PartShoppingListMembershipItem } from "@/server/shopping-lists/shoppingListMutations";

// The tabs of the parts list's details panel (#801). The page asks for the data, so that every tab can
// show its number of entries; what is in a tab is rendered only while it is the open one.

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
        <DetailFact label={copy.description}>{part.description}</DetailFact>
      ) : null}
      <div className="flex flex-wrap gap-x-8 gap-y-2 empty:hidden">
        {canSeeBalance && part.balanceQuantity !== null ? (
          <DetailFact label={copy.balance}>{part.balanceQuantity}</DetailFact>
        ) : null}
        {part.minimumStock !== null ? (
          <DetailFact label={copy.minimumStock}>{part.minimumStock}</DetailFact>
        ) : null}
        {part.lifecycleStatus !== null ? (
          <DetailFact label={copy.lifecycle}>{copy.lifecycleStatusLabels[part.lifecycleStatus]}</DetailFact>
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
            <PartAttributesTable copy={copy} part={part} workspaceAttributes={workspaceAttributes} />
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

function PartAttributesTable({
  copy,
  part,
  workspaceAttributes
}: {
  copy: PartDetailTabsCopy;
  part: PartsListItem;
  workspaceAttributes: AttributeListItem[];
}) {
  type Row = { id: string; attribute: AttributeListItem | undefined; name: string; displayValue: string };
  const rows = part.attributeValues.map(({ attributeId, displayValue }): Row => {
    const attribute = workspaceAttributes.find(({ id }) => id === attributeId);
    return { id: attributeId, attribute, name: attribute?.name ?? copy.newAttribute, displayValue };
  });
  const columns: InnerListColumn<Row>[] = [
    { id: "attribute", label: "Attribute", grows: true, defaultWidth: 140, sortBy: (row) => row.name, cell: (row) => row.name },
    {
      id: "value",
      label: "Value",
      grows: true,
      defaultWidth: 140,
      measuredQuantity: true,
      cellClassName: "text-[var(--color-text-primary)]",
      sortBy: (row) => row.displayValue,
      cell: (row) =>
        row.attribute?.type === "BOOLEAN" ? (
          <BooleanIndicator value={row.displayValue === "Yes"} label={row.displayValue} />
        ) : (
          row.displayValue
        )
    }
  ];

  return (
    <InnerList columns={columns} getRowKey={(row) => row.id} label={copy.attributes} listKey="part-attributes" rows={rows} />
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
  const locationColumns: InnerListColumn<(typeof rows)[number]>[] = [
    {
      id: "location",
      label: "Location",
      grows: true,
      defaultWidth: 160,
      sortBy: (row) => row.locationName,
      cell: (row) => row.locationName
    },
    {
      id: "stock",
      label: "Stock",
      defaultWidth: 130,
      cellClassName: "font-semibold text-[var(--color-text-primary)]",
      sortBy: (row) => sortableNumber(row.quantity),
      cell: (row) => (
        <>
          {row.quantity}
          {row.split ? <div className="text-xs font-normal text-[var(--color-text-secondary)]">{row.split}</div> : null}
        </>
      )
    },
    {
      id: "available",
      label: copy.available,
      defaultWidth: 110,
      isAbsent: condition !== "",
      cellClassName: "font-semibold text-[var(--color-text-primary)]",
      sortBy: (row) => sortableNumber(row.availableQuantity),
      cell: (row) => row.availableQuantity
    }
  ];
  const conditionColumns: InnerListColumn<(typeof conditions)[number]>[] = [
    {
      id: "condition",
      label: copy.stockCondition,
      grows: true,
      defaultWidth: 140,
      sortBy: (held) => STOCK_CONDITION_LABELS[held.condition],
      cell: (held) => STOCK_CONDITION_LABELS[held.condition]
    },
    {
      id: "stock",
      label: copy.stock,
      defaultWidth: 110,
      cellClassName: "font-semibold text-[var(--color-text-primary)]",
      sortBy: (held) => sortableNumber(held.quantity),
      cell: (held) => held.quantity
    },
    {
      id: "avgNetCost",
      label: copy.avgNetCost,
      defaultWidth: 150,
      cellClassName: "tabular-nums",
      sortBy: (held) => sortableNumber(held.avgNetCost),
      cell: (held) => (held.avgNetCost === null ? "—" : `${held.avgNetCost} ${primaryCurrency}`)
    }
  ];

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
          <InnerList
            alignTop
            columns={locationColumns}
            getRowKey={(row) => row.locationId}
            label={copy.locationsAndStock}
            listKey="part-locations"
            rows={rows}
          />
        )}
      </section>
      {conditions.some((held) => held.condition !== "NOT_STATED") ? (
        <section className="grid gap-2">
          <h3 className="text-sm font-semibold text-[var(--color-text-primary)]">{copy.stockByCondition}</h3>
          <InnerList
            columns={conditionColumns}
            getRowKey={(held) => held.condition}
            label={copy.stockByCondition}
            listKey="part-stock-conditions"
            rows={conditions}
          />
        </section>
      ) : null}
    </DetailColumns>
  );
}

/** An amount in the workspace's currency, with the one it was typed in under it. */
function PurchasePrice({
  currency,
  original,
  primary,
  primaryCurrency
}: {
  currency: string | null;
  original: string | null;
  primary: string | null;
  primaryCurrency: string;
}) {
  if (primary === null) return original === null ? "—" : `${original}${currency ? ` ${currency}` : ""}`;
  return (
    <>
      <span>
        {primary} {primaryCurrency}
      </span>
      {currency && currency !== primaryCurrency && original !== null ? (
        <p className="text-xs text-[var(--color-text-placeholder)]">
          {original} {currency}
        </p>
      ) : null}
    </>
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
  const columns: InnerListColumn<PartPurchaseOrderHistoryItem>[] = [
    {
      id: "order",
      label: copy.poHistoryColOrder,
      defaultWidth: 160,
      cellClassName: "font-mono text-xs",
      sortBy: (entry) => entry.orderNumber ?? entry.orderId.slice(0, 8),
      cell: (entry) => <PoLink poId={entry.orderId} reference={entry.orderNumber ?? entry.orderId.slice(0, 8)} />
    },
    {
      id: "supplier",
      label: copy.poHistoryColSupplier,
      grows: true,
      defaultWidth: 160,
      sortBy: (entry) => entry.supplierName,
      cell: (entry) => entry.supplierName
    },
    {
      id: "status",
      label: copy.poHistoryColStatus,
      defaultWidth: 130,
      sortBy: (entry) => entry.status,
      cell: (entry) => (
        <span
          className={`inline-block rounded px-1.5 py-0.5 font-mono text-xs font-medium ${
            entry.status === "RECEIVED" || entry.status === "CLOSED"
              ? "bg-green-100 text-green-800"
              : entry.status === "ORDERED"
                ? "bg-amber-100 text-amber-800"
                : "bg-[var(--color-bg-muted)] text-[var(--color-text-secondary)]"
          }`}
        >
          {entry.status}
        </span>
      )
    },
    {
      id: "date",
      label: copy.poHistoryColDate,
      defaultWidth: 130,
      cellClassName: "text-xs text-[var(--color-text-placeholder)]",
      sortBy: (entry) => (entry.orderedAt ? new Date(entry.orderedAt).getTime() : null),
      cell: (entry) => (entry.orderedAt ? <DateDisplay value={entry.orderedAt} /> : "—")
    },
    {
      id: "quantity",
      label: copy.poHistoryColQty,
      align: "right",
      defaultWidth: 100,
      cellClassName: "tabular-nums text-[var(--color-text-primary)]",
      sortBy: (entry) => sortableNumber(entry.quantity),
      cell: (entry) => entry.quantity
    },
    {
      id: "unitPriceNet",
      label: copy.poHistoryColUnitPriceNet,
      align: "right",
      defaultWidth: 160,
      cellClassName: "tabular-nums",
      sortBy: (entry) => sortableNumber(entry.unitPriceNetPrimary ?? entry.unitPriceNet),
      cell: (entry) => (
        <PurchasePrice
          currency={entry.currency}
          original={entry.unitPriceNet}
          primary={entry.unitPriceNetPrimary}
          primaryCurrency={primaryCurrency}
        />
      )
    },
    {
      id: "unitPriceGross",
      label: copy.poHistoryColUnitPriceGross,
      align: "right",
      defaultWidth: 160,
      cellClassName: "tabular-nums",
      sortBy: (entry) => sortableNumber(entry.unitPriceGrossPrimary ?? entry.unitPriceGross),
      cell: (entry) => (
        <PurchasePrice
          currency={entry.currency}
          original={entry.unitPriceGross}
          primary={entry.unitPriceGrossPrimary}
          primaryCurrency={primaryCurrency}
        />
      )
    }
  ];

  return (
    <InnerList
      flush
      columns={columns}
      getRowKey={(entry) => entry.orderId}
      label={copy.poHistory}
      listKey="part-purchase-orders"
      rows={rows}
    />
  );
}

function PartShoppingListsTable({ copy, rows }: { copy: PartDetailTabsCopy; rows: PartShoppingListMembershipItem[] }) {
  const columns: InnerListColumn<PartShoppingListMembershipItem>[] = [
    {
      id: "list",
      label: copy.slMembershipColList,
      defaultWidth: 280,
      sortBy: (entry) => entry.shoppingListName,
      cell: (entry) => <SlLink slId={entry.shoppingListId} name={entry.shoppingListName} />
    },
    {
      id: "quantity",
      label: copy.slMembershipColQty,
      align: "right",
      defaultWidth: 110,
      cellClassName: "tabular-nums text-[var(--color-text-primary)]",
      sortBy: (entry) => sortableNumber(entry.quantity),
      cell: (entry) => entry.quantity
    },
    {
      id: "notes",
      label: copy.slMembershipColNotes,
      grows: true,
      defaultWidth: 240,
      cellClassName: "text-[var(--color-text-muted)]",
      sortBy: (entry) => entry.notes,
      cell: (entry) => entry.notes ?? "—"
    }
  ];

  return (
    <InnerList
      flush
      columns={columns}
      getRowKey={(entry) => entry.shoppingListId}
      label={copy.shoppingLists}
      listKey="part-shopping-lists"
      rows={rows}
    />
  );
}

function PartAllocationsTable({ copy, rows }: { copy: PartDetailTabsCopy; rows: PartBuildAllocationItem[] }) {
  const quantity = {
    align: "right",
    defaultWidth: 110,
    cellClassName: "tabular-nums text-[var(--color-text-primary)]"
  } as const;
  const columns: InnerListColumn<PartBuildAllocationItem>[] = [
    {
      id: "build",
      label: copy.buildAllocationsColBuild,
      grows: true,
      defaultWidth: 180,
      sortBy: describeBuild,
      cell: (entry) => <BuildLink buildId={entry.buildId} label={describeBuild(entry)} />
    },
    {
      id: "state",
      label: copy.buildAllocationsColState,
      defaultWidth: 130,
      sortBy: (entry) => copy.buildStates[entry.state] ?? entry.state,
      cell: (entry) => <BuildStateBadge labels={copy.buildStates} state={entry.state} />
    },
    {
      ...quantity,
      id: "allocated",
      label: copy.buildAllocationsColAllocated,
      sortBy: (entry) => entry.allocatedQty,
      cell: (entry) => (entry.allocatedQty > 0 ? entry.allocatedQty : "—")
    },
    {
      ...quantity,
      id: "reserved",
      label: copy.buildAllocationsColReserved,
      sortBy: (entry) => entry.reservedQty,
      cell: (entry) => (entry.reservedQty > 0 ? entry.reservedQty : "—")
    }
  ];

  return (
    <InnerList
      columns={columns}
      getRowKey={(entry) => entry.buildId}
      label={copy.buildAllocations}
      listKey="part-build-allocations"
      rows={rows}
    />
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
          <PartAllocationsTable copy={copy} rows={allocations.data} />
        </section>
      ) : null}
      {production.data.length > 0 ? (
        <section className="grid gap-2">
          <h3 className="text-sm font-semibold text-[var(--color-text-primary)]">{copy.productionBuilds}</h3>
          <ProductionBuildsTable
            copy={copy}
            label={copy.productionBuilds}
            listKey="part-production-builds"
            rows={production.data}
          />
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
