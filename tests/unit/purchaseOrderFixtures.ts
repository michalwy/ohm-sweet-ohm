import type { PurchaseOrderDetailTabsInput } from "@/app/purchase-order-detail-tabs";

// An order as the preview and the dialog read it, in every state it can be in.

export type Order = NonNullable<PurchaseOrderDetailTabsInput["order"]>;
type Item = Order["items"][number];
type Cost = Order["additionalCosts"][number];
type Receipt = Order["receipts"][number];
type Return = Order["returns"][number];

export const part: Item = {
  id: "item-1",
  partId: "part-1",
  partCatalogNumber: "NE555P",
  partDescription: "Timer, bipolar, DIP-8",
  manufacturerName: "Texas Instruments",
  partLifecycleStatus: "NRND",
  description: null,
  isEquipment: false,
  equipmentId: null,
  equipmentName: null,
  sourceShoppingListItemId: null,
  quantity: "20",
  receivedQuantity: "0",
  returnedQuantity: "0",
  goneQuantity: "0",
  outstandingQuantity: "0",
  supplierSku: "SKU-555",
  unitPrice: "1.0976",
  unitGrossPrice: "1.35",
  isPricedGross: true,
  priceEstimated: false,
  lineNetValue: "21.95",
  lineGrossValue: "27.00",
  lineNetValuePrimary: "94.39",
  lineGrossValuePrimary: "116.10",
  currency: "EUR",
  taxRate: null,
  notes: null,
  partDefaultLocationId: null,
  partCurrentStock: "0"
};

export const freeText: Item = {
  ...part,
  id: "item-2",
  partId: null,
  partCatalogNumber: null,
  partDescription: null,
  manufacturerName: null,
  partLifecycleStatus: null,
  description: "Oscilloscope probe",
  supplierSku: null,
  partCurrentStock: null
};

/** A line of equipment, and the two records its delivery made (#895). */
export const equipmentLine: Item = { ...freeText, id: "item-3", isEquipment: true, description: "Bench scope", quantity: "2" };
export const equipmentRecords: Order["equipment"] = ["SN-1", "SN-2"].map((serialNumber, index) => ({
  itemId: equipmentLine.id,
  receiptId: "receipt-1",
  equipmentId: `equipment-${index + 1}`,
  equipmentName: `Bench scope (${serialNumber})`,
  state: "WORKING",
  quantity: 1,
  isNew: true,
  addedLater: false
}));

export const cost: Cost = {
  id: "cost-1",
  label: "Shipping",
  amount: "10.00",
  taxRate: null,
  grossAmount: "12.30",
  amountPrimary: "43.00",
  grossAmountPrimary: "52.89",
  entered: null,
  exchangeRate: null,
  afterReceipt: null
};

const lateCost: Cost = {
  ...cost,
  id: "cost-2",
  label: "Customs",
  entered: { currency: "USD", amount: "5.00", grossAmount: "6.15" },
  exchangeRate: { rate: "4.01", source: "PROVIDER", date: "2026-12-20" },
  afterReceipt: { inStock: "20.05", awaitingReceipt: "0.00", onOrderOnly: "0.00" }
};

const receipt: Receipt = {
  id: "receipt-1",
  receivedAt: "2026-12-10T10:00:00.000Z",
  createdAt: "2026-12-10T10:00:00.000Z",
  authorName: "Ada",
  undoneAt: null,
  undoneByName: null,
  lines: [{ itemId: "item-1", quantity: "8", goneQuantity: "0", replacement: false, locationName: "Drawer A", condition: "NEW" }]
};

const returned: Return = {
  id: "return-1",
  itemId: "item-1",
  quantity: "3",
  replacement: false,
  awaitedQuantity: "0",
  replacedQuantity: "0",
  reason: "bent pins",
  locationName: "Drawer A",
  condition: "NEW",
  createdAt: "2026-12-12T10:00:00.000Z",
  authorName: "Ada",
  undoneAt: null,
  undoneByName: null,
  undoable: true,
  equipmentId: null,
  equipmentName: null
};

export const draft: Order = {
  id: "order-1",
  supplierId: "supplier-1",
  supplierName: "TME",
  sourceShoppingListId: null,
  status: "DRAFT",
  orderNumber: "PO-118",
  supplierOrderNumber: "ZS/88123",
  platform: "Allegro",
  currency: "EUR",
  taxRate: "23",
  priceEntryMode: "gross",
  supplierDefaultTaxRate: null,
  supplierDefaultPriceEntryMode: null,
  orderedAt: null,
  receivedAt: null,
  notes: "Ask for one parcel.",
  createdByName: "Grace",
  createdAt: "2026-12-01T10:00:00.000Z",
  updatedAt: "2026-12-01T10:00:00.000Z",
  totalNetValue: "31.95",
  totalGrossValue: "39.30",
  totalNetValuePrimary: "137.39",
  totalGrossValuePrimary: "168.99",
  additionalCosts: [cost],
  additionalCostsLocked: false,
  estimatedExchangeRate: { rate: "4.3", source: "PROVIDER", date: "2026-12-01" },
  lockedAfterReceipt: false,
  items: [part, freeText],
  receipts: [],
  returns: [],
  equipment: [],
  parcels: []
};

export const parcel: Order["parcels"][number] = {
  id: "parcel-1",
  carrier: "INPOST",
  trackingNumber: "600123",
  trackingUrl: "https://inpost.pl/sledzenie-przesylek?number=600123"
};
export const otherParcel: Order["parcels"][number] = {
  id: "parcel-2",
  carrier: "OTHER",
  trackingNumber: null,
  trackingUrl: "https://track.example/a?b=1"
};

const waiting = { ...part, outstandingQuantity: "20" };
const partly = { ...part, receivedQuantity: "8", outstandingQuantity: "12" };
export const whole = { ...part, receivedQuantity: "20" };

/** The order in every state it can be in. */
export const states = {
  draft,
  ordered: { ...draft, status: "ORDERED", orderedAt: "2026-12-02T10:00:00.000Z", items: [waiting] },
  partlyReceived: {
    ...draft,
    status: "ORDERED",
    orderedAt: "2026-12-02T10:00:00.000Z",
    items: [partly],
    lockedAfterReceipt: true,
    additionalCostsLocked: true,
    receipts: [receipt]
  },
  received: {
    ...draft,
    status: "RECEIVED",
    orderedAt: "2026-12-02T10:00:00.000Z",
    receivedAt: "2026-12-10T10:00:00.000Z",
    items: [whole],
    lockedAfterReceipt: true,
    additionalCostsLocked: true,
    additionalCosts: [cost, lateCost],
    receipts: [receipt],
    returns: [returned]
  },
  closed: {
    ...draft,
    status: "CLOSED",
    items: [{ ...partly, outstandingQuantity: "0" }],
    lockedAfterReceipt: true,
    additionalCostsLocked: true,
    receipts: [receipt]
  },
  cancelled: { ...draft, status: "CANCELLED" }
} satisfies Record<string, Order>;
