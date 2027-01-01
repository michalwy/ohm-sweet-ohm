import { recordEditCopy } from "@/app/record-edit-copy";
import { orderEquipmentCopy } from "@/app/order-equipment-copy";
import { storedText, type OrderForm } from "@/lib/purchaseOrderForm";
import type { EditProblem } from "@/lib/recordEdit";

// Why an order could not be saved, in the words of its dialog (`purchase-order-dialog.tsx`, #805).

export type PurchaseOrderProblemCopy = {
  nameRequired: string;
  quantityRequired: string;
  descriptionRequired: string;
  labelRequired: string;
  unitPriceInvalid: string;
  lineTotalInvalid: string;
  pricesDisagree: string;
  taxRateInvalid: string;
  amountRequired: string;
  partGone: string;
  supplierGone: string;
  orderGone: string;
  orderFinished: string;
  exchangeRateUnavailableTitle: string;
  itemCurrencyDiffers: string;
  trackingNumberRequired: string;
  trackingNumberTooLong: string;
  trackingLinkInvalid: string;
  parcelsNotOnDraft: string;
};

/**
 * One problem in words: what its field needs, or what somebody else made of it meanwhile. Of a problem at
 * several fields, the first one decides.
 */
export function describeOrderProblem(
  { line, fields: [field], code }: EditProblem,
  {
    copy,
    form,
    getErrorMessage
  }: {
    copy: PurchaseOrderProblemCopy;
    form: OrderForm | null;
    /** The page's words for an error that is not about a field here. */
    getErrorMessage: (code: string) => string;
  }
): string {
  switch (code) {
    case "supplier-required":
      return copy.nameRequired;
    case "supplier-not-found":
      return copy.supplierGone;
    case "missing-required-fields":
      return field === "label" ? copy.labelRequired : field === "quantity" ? copy.quantityRequired : copy.descriptionRequired;
    case "invalid-quantity":
      return copy.quantityRequired;
    case "fractional-equipment-quantity":
      return orderEquipmentCopy.wholePieces;
    case "invalid-tax-rate":
      return copy.taxRateInvalid;
    case "invalid-item-price":
    case "invalid-unit-price":
    case "invalid-line-total":
      return field === "lineTotal" ? copy.lineTotalInvalid : copy.unitPriceInvalid;
    case "invalid-unit-price-line-total":
      return copy.pricesDisagree;
    case "invalid-additional-cost-amount":
      return copy.amountRequired;
    case "invalid-item-currency":
      return copy.itemCurrencyDiffers;
    case "missing-tracking-number":
      return copy.trackingNumberRequired;
    case "invalid-tracking-number":
      return copy.trackingNumberTooLong;
    case "invalid-tracking-url":
      return copy.trackingLinkInvalid;
    case "parcels-not-on-draft":
      return copy.parcelsNotOnDraft;
    case "part-not-found":
      return copy.partGone;
    case "purchase-order-not-found":
      return copy.orderGone;
    case "order-already-received":
    case "order-closed":
    case "order-cancelled":
      return copy.orderFinished;
    case "exchange-rate-unavailable":
      return copy.exchangeRateUnavailableTitle;
    case "purchase-order-item-not-found":
    case "additional-cost-not-found":
    case "parcel-not-found":
      return recordEditCopy.lineGone;
    case "changed-meanwhile":
      return form && field ? describeChange(form, line, field) : recordEditCopy.lineChangedMeanwhile;
    default:
      return getErrorMessage(code);
  }
}

function describeChange(form: OrderForm, line: string | null, field: string): string {
  const { stored } = storedText(form, line, field);
  const value =
    field === "supplierId" ? (form.stored?.supplierName ?? stored) : field === "orderedAt" ? stored.replace("T", " ") : stored;
  return recordEditCopy.changedMeanwhile.replace("{value}", () => value || recordEditCopy.emptyValue);
}
