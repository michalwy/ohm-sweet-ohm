import type { EquipmentState } from "@/lib/equipment";
import { WARRANTY_SOON_DAYS } from "@/lib/equipment";
import { requestFailedText } from "@/app/request-failed-copy";
import { formatFileSize } from "@/lib/fileSize";
import type { UploadRefusal } from "@/lib/fileUploads";

// The texts of workshop equipment (#894), on its page, in the menu and in a location's preview.

export const equipmentStateNames: Record<EquipmentState, string> = {
  WORKING: "Working",
  BROKEN: "Broken",
  IN_REPAIR: "In repair",
  LENT: "Lent",
  SOLD: "Sold",
  RETIRED: "Retired",
  RETURNED: "Returned"
};

export const warrantiesEndingSoonText = (count: number) =>
  `${count} ${count === 1 ? "warranty ends" : "warranties end"} within ${WARRANTY_SOON_DAYS} days`;

export const equipmentCopy = {
  add: "Add equipment",
  edit: "Edit",
  delete: "Delete",
  close: "Close",
  cancel: "Cancel",
  lend: "Lend",
  takeBack: "Take back",
  changeState: "Change state",

  search: "Search equipment",
  configureList: "Configure list",
  visibleColumns: "Visible columns",
  countSummary: "{visible} of {total} records",
  loading: "Loading equipment…",
  loadingMore: "Loading more equipment…",
  loadError: "Failed to load the equipment.",
  empty: "No equipment yet.",
  emptyHere: "All equipment is sold, retired or returned. The State filter shows it.",
  noLocation: "No location",
  anyLocation: "All",
  warrantyFilter: "Warranty",
  warrantySoonFilter: `Ends within ${WARRANTY_SOON_DAYS} days`,

  name: "Name",
  category: "Category",
  categoryPlaceholder: "e.g. Oscilloscopes",
  manufacturer: "Manufacturer",
  model: "Model",
  serialNumber: "Serial number",
  quantity: "Quantity",
  state: "State",
  lentTo: "Lent to",
  lentUntil: "Lent until",
  location: "Location",
  warrantyEndsOn: "Warranty ends on",
  manual: "Manual",
  openManual: "Open the manual",
  notes: "Notes",
  created: "Created",
  supplier: "Supplier",
  purchasedOn: "Purchased on",
  price: "Price per piece",
  netPrice: "Net price per piece",
  grossPrice: "Gross price per piece",
  taxRate: "Tax rate (%)",
  /** After a price typed before net and gross were told apart (#895). */
  unmarkedPrice: "net or gross not recorded",
  purchaseOrder: "Purchase order",
  orderNumber: "Order number",

  detailsTab: "Details",
  historyTab: "History",
  recordHeading: "Equipment",
  purchaseHeading: "Purchase",
  noPurchase: "No purchase is recorded.",
  ordersHeading: "Bought on orders",
  orders: {
    order: "Order",
    receivedAt: "Received",
    quantity: "Pieces",
    replacement: "replacement",
    noNumber: "Order without a number"
  },
  replaces: "Replacement for",
  replacedBy: "Replaced by",
  loadingDetails: "Loading details…",
  requestFailed: requestFailedText,
  warrantyEndsSoon: "Ends soon",
  warrantyEnded: "Ended",

  history: {
    day: "Day",
    change: "Change",
    note: "Note",
    author: "Entered by",
    recorded: "Entered",
    added: "Added: {quantity} pcs., {location}",
    state: "{from} → {to}",
    lent: "{from} → Lent to {lentTo}",
    lentUntil: "{from} → Lent to {lentTo} until {day}",
    moved: "Location: {from} → {to}",
    counted: "Quantity: {from} → {to}",
    noLocation: "no location",
    empty: "No history."
  },

  form: {
    addTitle: "Add equipment",
    editTitle: "Edit equipment",
    create: "Add equipment",
    save: "Save changes",
    warrantyMonths: "Warranty in months",
    warrantyMonthsPlaceholder: "e.g. 24",
    warrantyHeading: "Warranty and manual",
    manualUrl: "Link to the manual",
    currency: "Currency",
    priceMode: "The price is",
    priceModes: { "": "not recorded", net: "Net", gross: "Gross" },
    fromOrder: "It came on order {order}. Supplier, day and price follow the order and change there.",
    chooseLocation: "Choose a location",
    changeNote: "Note for the history",
    changeNotePlaceholder: "Why the location or the quantity changes",
    chooseSupplier: "Choose a supplier",
    noSuppliers: "No matching suppliers",
    loadingSuppliers: "Loading suppliers…"
  },
  locationSelect: {
    chooseLocation: "Choose a location",
    searchLocations: "Search locations",
    noMatchingLocations: "No matching locations",
    expandLocation: "Expand",
    collapseLocation: "Collapse"
  },
  stateForm: {
    lendTitle: "Lend {name}",
    takeBackTitle: "Take back {name}",
    changeTitle: "Change the state of {name}",
    save: "Save",
    newState: "New state",
    chooseState: "Choose a state",
    day: "Day it happened",
    lentTo: "Lent to",
    lentUntil: "Until when",
    note: "Note",
    allPieces: "All {quantity} pieces change together.",
    leavesPlace: "It will no longer have a location: {location}."
  },

  files: {
    tab: "Files",
    picture: "Picture",
    add: "Add files",
    hint: "Drop pictures and files anywhere on this panel, or choose them. One may have at most {size}.",
    drop: "Drop to add to {name}",
    loading: "Loading files…",
    empty: "No pictures or files yet.",
    showMore: "Show more",
    pictures: "Pictures",
    others: "Other files",
    name: "Name",
    size: "Size",
    added: "Added",
    addedBy: "Added by",
    open: "Open {name}",
    download: "Download",
    mainPicture: "Main picture",
    makeMain: "Make main picture",
    preparing: "In preparation. It appears here in a moment.",
    failed: "This picture is damaged and cannot be shown. Delete it and add it again.",
    unavailable: "Not available right now.",
    uploadsLabel: "Files being added",
    uploadStates: { waiting: "Waiting", storing: "Storing…" },
    dismiss: "Dismiss {name}",
    refusedElsewhere: "{name} was not added. {reason}",
    deleteBody: "The file is deleted for good.",
    deletedToast: "File deleted."
  },

  deleteTitle: "Delete",
  deleteBody:
    "The record and its whole history are deleted for good. To keep what was sold or scrapped on record, change its state instead.",
  deleteBodyFiles: { one: "Its file is deleted with it.", many: "Its {count} files are deleted with it." },

  addedToast: "Equipment added.",
  savedToast: "Changes saved.",
  stateToast: "State changed.",
  deletedToast: "Equipment deleted.",

  atLocation: {
    tab: "Equipment",
    loading: "Loading equipment…",
    loadError: "Equipment could not be loaded.",
    empty: "No equipment is kept here.",
    emptyWithSublocations: "No equipment is kept here or in any sublocation."
  }
};

/** Why a save was refused, in words, and the field it is about; without one it stands by the button. */
export type EquipmentRefusal = { field?: string; text: string };

const refusals: Record<string, EquipmentRefusal> = {
  "equipment-name-required": { field: "name", text: "Enter a name." },
  "invalid-manual-url": { field: "manualUrl", text: "Enter a whole http(s) address." },
  "purchase-currency-required": { field: "currency", text: "Choose a currency." },
  "purchase-price-required": { field: "price", text: "Enter the price." },
  "invalid-tax-rate": { field: "taxRate", text: "Not a valid tax rate." },
  "purchase-from-order": { text: "Its purchase follows the order it came on. Change it there." },
  "equipment-from-order": {
    text: "It came on a purchase order, so it is not deleted. Retire it, or undo the receipt or the adding on the order."
  },
  "invalid-purchase-price": { field: "price", text: "Enter 0 or more, at most 4 decimals." },
  "supplier-not-found": { field: "supplierId", text: "It no longer exists. Choose again." },
  "manufacturer-not-found": { text: "The manufacturer was deleted at the same moment. Try again." },
  "location-not-found": { field: "locationId", text: "It no longer exists. Choose again." },
  "location-not-assignable": { field: "locationId", text: "It only groups other locations." },
  "location-archived": { field: "locationId", text: "It is archived." },
  "equipment-is-gone": { field: "locationId", text: "Sold or retired equipment has no location." },
  "invalid-date-in-future": { field: "happenedOn", text: "It cannot be in the future." },
  "invalid-date": { text: "One of the days does not exist. Check them and try again." },
  "lent-to-required": { field: "lentTo", text: "Enter who has it." },
  "invalid-lent-until": { field: "lentUntil", text: "It is before the day it was lent." },
  "equipment-already-in-state": { field: "state", text: "It is in this state already." },
  "equipment-returned": { text: "It was returned to the supplier, so its state cannot change." },
  "equipment-not-found": { text: "This record no longer exists. Reload the page." },
  "concurrent-change-try-again": { text: "Someone changed it at the same moment. Nothing was saved: try again." },
  "workspace-permission-denied": { text: "You do not have permission to do this." },
  "invalid-input": { text: "Check the fields and try again." }
};

export const describeEquipmentRefusal = (code: string): EquipmentRefusal =>
  refusals[code] ?? { text: requestFailedText };

/** What is asked before a record is deleted: the files that go with it are named, as nothing brings them back. */
export function describeEquipmentDeletion(fileCount: number): string {
  const { one, many } = equipmentCopy.deleteBodyFiles;
  if (fileCount === 0) return equipmentCopy.deleteBody;
  return `${fileCount === 1 ? one : many.replace("{count}", String(fileCount))} ${equipmentCopy.deleteBody}`;
}

const fileRefusals: Record<string, string> = {
  "file-too-large": "It is too large: one file may have at most {size}.",
  "file-empty": "It is empty.",
  "file-is-folder": "A folder cannot be added. Add the files in it.",
  "file-name-required": "Enter a name.",
  "picture-heic-not-supported": "HEIC pictures cannot be added. Save it as JPEG and add that.",
  "picture-too-many-pixels": "It has more than 50 megapixels. Save a smaller version and add that.",
  "picture-unreadable": "The picture is damaged or cannot be read.",
  "files-unavailable": "Files are not available right now. Try again later.",
  "files-not-offered": "Files cannot be kept here any more. Reload the page.",
  "stored-file-not-found": "This file no longer exists.",
  "no-answer": "The connection broke off. Look whether the file is there before you add it again."
};

/** Why a file was not added, changed or opened, in words (#897). */
export function describeFileRefusal({ error, maxBytes }: UploadRefusal): string {
  const text = fileRefusals[error];
  if (text === undefined) return describeEquipmentRefusal(error).text;
  return text.replace("{size}", () => (maxBytes ? formatFileSize(maxBytes) : "the limit of this installation"));
}
