/** The words of equipment lines on purchase orders (#895), for the order's windows and its details. */
export const orderEquipmentCopy = {
  equipment: "Equipment",
  namePlaceholder: "e.g. Oscilloscope, test leads",
  /** In the edit window, under the name of a new line. */
  target: "What is bought",
  newEquipment: "New equipment",
  moreOf: "More of {name}",
  search: "Search equipment",
  noMatches: "No matching equipment",
  chooseRecord: "Choose a record",
  recordOption: "{quantity} pcs.",
  recordOptionAt: "{quantity} pcs., {location}",

  receive: {
    records: "Equipment records",
    EACH: "A record for each piece",
    ONE: "One record with the quantity",
    EXISTING: "Add to a record there is",
    record: "Record",
    warrantyMonths: "Warranty in months",
    warrantyMonthsPlaceholder: "e.g. 24",
    warrantyEndsOn: "or until",
    serialNumber: "Serial number",
    serialNumberOf: "Serial number {number}",
    goesBack: "Goes back into {name}, which it was returned from.",
    staysWhereItIs: "Stays where it is",
    /** Chosen in the location field; the record can get one later. */
    noLocation: "No location"
  },

  returned: {
    record: "Which one goes back",
    chooseRecord: "Choose a record",
    recordOption: "{name} ({quantity} pcs.)",
    noRecord: "Pieces without a record",
    recordRequired: "Choose which one goes back.",
    exceedsRecord: "That is more than this record holds of this order.",
    body: "The record is marked as returned to the supplier; of one with a quantity only what goes back is taken off. The received quantity stays; the return is shown beside it."
  },

  /** Records for what was received without one (#896). */
  add: {
    action: "Add to equipment",
    title: "Add to equipment",
    bodyOne:
      "The received piece gets its equipment record, with the supplier, the price and the delivery date of this order. The order's figures stay as they are.",
    body: "The {quantity} received pieces without a record get theirs, with the supplier, the price and the delivery date of this order. The order's figures stay as they are.",
    warrantyHint: "A warranty in months counts from the day the pieces were received.",
    location: "Location",
    submit: "Add to equipment",
    addedToast: "Added to equipment."
  },

  /** Taking that back. */
  takeBack: {
    undone: "Undone",
    undo: "Undo adding",
    confirmTitle: "Undo adding to equipment?",
    confirmBody: "The order stays as it is, and the item is as it was before it was added.",
    confirm: "Undo adding",
    refusals: {} as Record<string, string>,
    undoneToast: "Taken back from equipment."
  },

  undo: {
    deletes: "Deletes the record {name}",
    takesOff: "Takes {quantity} off the record {name}",
    restores: "Puts the record {name} back as it was before the return"
  },

  refusals: {
    "receipt-equipment-changed":
      "The state or the quantity of {equipment} was changed after this receipt, so it can no longer be undone. If it went back to the supplier, use Return.",
    "return-equipment-changed":
      "The state or the quantity of {equipment} was changed after this return, so it can no longer be undone.",
    "added-equipment-changed":
      "The state or the quantity of {equipment} was changed after it was added, so this can no longer be undone.",
    "equipment-received-since":
      "More of {item} was received as equipment since. Undo that receipt first.",
    "equipment-has-files":
      "{equipment} has files, and they would be deleted with it. Delete them first if you mean to undo this."
  } as Record<string, string>,

  /** By error code, where the order's own words say nothing. */
  errors: {
    "too-many-equipment-records":
      "One line makes at most 50 records at once. Receive it in parts, or make one record with the quantity.",
    "equipment-record-required": "Choose the equipment record.",
    "equipment-not-found": "This equipment record is no longer there. Choose another one.",
    "equipment-is-gone": "This equipment is no longer in the workshop, so nothing can be added to it or returned from it.",
    "equipment-not-working": "Pieces can be added only to equipment that is in the workshop and works.",
    "equipment-not-on-item": "This record has no pieces of this item that could go back.",
    "return-exceeds-equipment": "That is more than this record holds of this order.",
    "invalid-warranty": "Enter a warranty of 1 to 600 months, or the day it ends.",
    "no-pieces-without-record": "Every received piece of this item has its record already, or went back to the supplier.",
    "nothing-added-to-equipment": "There is nothing to undo any more: this item was not added to equipment afterwards.",
    "invalid-equipment-item": "An item is either a part or equipment."
  } as Record<string, string>,

  /** A part and equipment are counted whole. */
  wholePieces: "Equipment is counted in whole pieces."
};

/** What taking received pieces out of their records does to each of them. */
export function describeTakenBack(
  pieces: Array<{ equipmentId: string; equipmentName: string; isNew: boolean; quantity: number }>
): string[] {
  const deleted = new Set(pieces.flatMap(({ equipmentId, isNew }) => (isNew ? equipmentId : [])));
  const { deletes, takesOff } = orderEquipmentCopy.undo;
  return pieces.flatMap(({ equipmentId, equipmentName, isNew, quantity }) => {
    if (!isNew && deleted.has(equipmentId)) return [];
    return (isNew ? deletes : takesOff).replace("{quantity}", String(quantity)).replace("{name}", () => equipmentName);
  });
}
