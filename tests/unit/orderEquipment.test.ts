import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { createElement } from "react";

import { equipmentLine, equipmentRecords } from "./purchaseOrderFixtures";
import { renderDetailTab } from "./renderDetailTab";

import { ReceiveEquipmentFields } from "@/app/purchase-order-receive-equipment";
import { describeTakenBack } from "@/app/order-equipment-copy";
import {
  countNewRecords,
  countPiecesWithoutRecord,
  getReplacedRecord,
  getReturnableRecords,
  MAX_NEW_EQUIPMENT_RECORDS,
  readReceivedEquipment,
  startReceivedEquipment,
  type ReceivedEquipmentTexts
} from "@/lib/orderEquipment";

const item = { id: equipmentLine.id, equipmentId: null, equipmentName: null, outstandingQuantity: "2" };
const [scope] = equipmentRecords;
const pack = { ...scope!, equipmentId: "pack", equipmentName: "Probe", quantity: 10 };
const back = {
  itemId: item.id,
  equipmentId: "pack" as string | null,
  quantity: "4",
  awaitedQuantity: "4",
  undoneAt: null as string | null
};

describe("receiving equipment of an order (#895)", () => {
  const start = (equipment = equipmentRecords, changed: Partial<typeof item> | { equipmentId: string } = {}) => {
    const { records, equipmentId } = startReceivedEquipment({ equipment }, { ...item, ...changed });
    return [records, equipmentId];
  };

  test("it starts with a record for each piece, and with the record that is known to get more", () => {
    assert.deepEqual(start([]), ["EACH", ""]);
    assert.deepEqual(start(), ["EACH", ""]);
    assert.deepEqual(start([], { equipmentId: "probes" }), ["EXISTING", "probes"]);
    // The rest of what was received as one record with a quantity.
    assert.deepEqual(start([pack]), ["EXISTING", "pack"]);
    assert.deepEqual(start([{ ...pack, state: "LENT" }]), ["EACH", ""]);
    assert.deepEqual(start([{ ...pack, itemId: "another" }]), ["EACH", ""]);
    assert.deepEqual(start([], { outstandingQuantity: String(MAX_NEW_EQUIPMENT_RECORDS + 1) }), ["ONE", ""]);
  });

  const texts: ReceivedEquipmentTexts = {
    records: "EACH",
    equipmentId: "",
    serialNumbers: [" SN-1 ", "", "SN-3"],
    warrantyMonths: "24",
    warrantyEndsOn: ""
  };
  const sent = (changed: Partial<ReceivedEquipmentTexts>, pieces = 2) => {
    const result = readReceivedEquipment({ ...texts, ...changed }, pieces);
    return result.ok ? result.equipment : result.code;
  };

  test("what is sent fits the records that are made", () => {
    assert.deepEqual(sent({}), {
      records: "EACH",
      equipmentId: null,
      serialNumbers: ["SN-1", null],
      warrantyMonths: 24,
      warrantyEndsOn: null
    });
    assert.deepEqual(sent({ records: "ONE", warrantyMonths: "", warrantyEndsOn: "2029-01-01" }, 10), {
      records: "ONE",
      equipmentId: null,
      serialNumbers: ["SN-1"],
      warrantyMonths: null,
      warrantyEndsOn: "2029-01-01"
    });
    // A record there is keeps its own number and warranty.
    assert.deepEqual(sent({ records: "EXISTING", equipmentId: "pack" }), {
      records: "EXISTING",
      equipmentId: "pack",
      serialNumbers: [],
      warrantyMonths: null,
      warrantyEndsOn: null
    });
    assert.deepEqual(
      [countNewRecords({ records: "EACH" }, 3), countNewRecords({ records: "ONE" }, 3), countNewRecords({ records: "ONE" }, 0)],
      [3, 1, 0]
    );
  });

  test("only what makes a record needs a location", () => {
    const needsLocation = (changed: Partial<ReceivedEquipmentTexts>) => {
      const result = readReceivedEquipment({ ...texts, ...changed }, 2);
      return result.ok && result.needsLocation;
    };
    assert.deepEqual([needsLocation({}), needsLocation({ records: "EXISTING", equipmentId: "pack" })], [true, false]);
  });

  test("what would be refused is said before it is sent", () => {
    assert.equal(sent({}, MAX_NEW_EQUIPMENT_RECORDS + 1), "too-many-equipment-records");
    assert.equal(sent({ records: "EXISTING" }), "equipment-record-required");
    for (const warrantyMonths of ["0", "1.5", "601", "two"]) assert.equal(sent({ warrantyMonths }), "invalid-warranty");
  });

  test("the fields follow the choice", () => {
    const html = (changed: Partial<ReceivedEquipmentTexts>, goesBackInto: string | null = null) =>
      renderDetailTab(
        createElement(ReceiveEquipmentFields, {
          goesBackInto,
          item,
          pieces: 2,
          texts: { ...texts, ...changed },
          workspaceSlug: "bench",
          onChange: () => {}
        })
      );

    assert.match(html({}), /Warranty in months.*Serial number 1.*Serial number 2/);
    assert.doesNotMatch(html({ records: "ONE" }), /Serial number 1/);
    assert.match(html({ records: "ONE" }), /Serial number/);
    assert.doesNotMatch(html({ records: "EXISTING" }), /Serial number|Warranty/);
    assert.equal(html({}, "Probe").replace(/<[^>]*>/g, ""), "Goes back into Probe, which it was returned from.");
  });
});

describe("returns of equipment (#895)", () => {
  test("a record gives back what the order put into it, less what went back already", () => {
    const names = (returns: Array<typeof back>, equipment = [...equipmentRecords, pack]) =>
      getReturnableRecords({ equipment, returns }, item.id).map(({ name, quantity }) => `${name} ${quantity}`);

    assert.deepEqual(names([]), ["Bench scope (SN-1) 1", "Bench scope (SN-2) 1", "Probe 10"]);
    assert.deepEqual(names([back]), ["Bench scope (SN-1) 1", "Bench scope (SN-2) 1", "Probe 6"]);
    assert.deepEqual(names([{ ...back, undoneAt: "2026-12-20" }], [pack]), ["Probe 10"]);
    // Two deliveries of one record, one that is gone, and another item's.
    assert.deepEqual(names([], [pack, { ...pack, quantity: 5 }]), ["Probe 15"]);
    assert.deepEqual(names([], [{ ...pack, state: "SOLD" }, { ...pack, itemId: "another" }]), []);
  });

  test("replacements of accessories go back into their record by themselves, and nothing else does", () => {
    const into = (returns: Array<typeof back>, equipment = [pack], outstandingQuantity = "4") =>
      getReplacedRecord({ equipment, returns }, { ...item, outstandingQuantity });

    assert.deepEqual(into([back]), { name: "Probe", isReturned: false });
    assert.deepEqual(into([back], [{ ...pack, state: "RETURNED" }]), { name: "Probe", isReturned: true });
    // Some of what comes is no replacement, or of another record, or has none.
    assert.equal(into([back], [pack], "5"), null);
    assert.equal(into([back, { ...back, equipmentId: "another" }], [pack], "8"), null);
    assert.equal(into([{ ...back, equipmentId: null }]), null);
    assert.equal(into([{ ...back, undoneAt: "2026-12-20" }]), null);
    assert.equal(into([back], [{ ...pack, state: "BROKEN" }]), null);
    // A device gets a new record, with a number and a warranty of its own.
    const device = { ...back, equipmentId: scope!.equipmentId, quantity: "1", awaitedQuantity: "1" };
    assert.equal(into([device], equipmentRecords, "1"), null);
  });
});

describe("pieces that were received without a record (#896)", () => {
  const received = { ...equipmentLine, quantity: "5", receivedQuantity: "5" };
  const count = (changed: Partial<typeof received> = {}, returns: Array<typeof back> = [], equipment = equipmentRecords) =>
    countPiecesWithoutRecord({ equipment, returns }, { ...received, ...changed });

  test("they are what came, less what is gone, went back or is in a record", () => {
    assert.equal(count({}, [], []), 5);
    assert.equal(count(), 3);
    assert.equal(count({ receivedQuantity: "2" }), 0);
    assert.equal(count({ goneQuantity: "1", returnedQuantity: "1" }), 1);
    // A piece that went back from its record was not one without.
    const fromRecord = { ...back, equipmentId: "equipment-1", quantity: "1" };
    assert.equal(count({ returnedQuantity: "1" }, [fromRecord]), 3);
    assert.equal(count({ returnedQuantity: "1" }, [{ ...fromRecord, equipmentId: null }]), 2);
    assert.equal(count({}, [{ ...fromRecord, undoneAt: "2027-01-01T00:00:00.000Z" }]), 3);
  });

  test("a part has none, and neither has what is not counted whole", () => {
    assert.equal(count({ partId: "part-1" }, [], []), 0);
    assert.equal(count({ quantity: "5.5" }, [], []), 0);
    assert.equal(count({ receivedQuantity: "2.5" }, [], []), 0);
  });

  test("a record made of several deliveries is named once when it goes", () => {
    const pack = { equipmentId: "pack", equipmentName: "Probe", quantity: 2 };
    assert.deepEqual(describeTakenBack([{ ...pack, isNew: true }, { ...pack, isNew: false }]), ["Deletes the record Probe"]);
    assert.deepEqual(describeTakenBack([{ ...pack, isNew: false }]), ["Takes 2 off the record Probe"]);
  });
});
