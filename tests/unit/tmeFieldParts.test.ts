import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { splitAcDcRating } from "../../src/server/integrations/acDcRatings";
import { divideTmeField, divideTmeFields } from "../../src/server/integrations/tmeFieldParts";

const attribute = (name: string, value: string) => ({ name, value, unit: null });
const divide = (name: string, value: string) =>
  divideTmeField(attribute(name, value))?.map((part) => [part.name, part.value]) ?? null;

describe("several values in one TME field (#761)", () => {
  test("a range is a minimum and a maximum", () => {
    for (const [name, value, min, max] of [
      ["Supply voltage", "2.3...5.5V DC", "2.3V DC", "5.5V DC"],
      ["Input voltage", "1.5...12V DC", "1.5V DC", "12V DC"],
      ["Operating temperature", "-40...85°C", "-40°C", "85°C"],
      ["Operating temperature", "-40...+85 °C", "-40 °C", "+85 °C"],
      ["Operating temperature", "-65…-10°C", "-65°C", "-10°C"],
      ["Supply voltage", "2.3 ... 5.5 V DC", "2.3 V DC", "5.5 V DC"],
      ["Supply voltage", "90...264VAC", "90VAC", "264VAC"],
      ["Output current", "10mA...1A", "10mA", "1A"],
      ["Frequency", "10kHz...1MHz", "10kHz", "1MHz"],
      ["Slew rate", "0.5...13V/µs", "0.5V/µs", "13V/µs"],
      ["Humidity", "10...90%", "10%", "90%"],
      // The unit written on both values, with the mark on one or both.
      ["Supply voltage", "2.3V...5.5V", "2.3V", "5.5V"],
      ["Supply voltage", "2.3V...5.5V DC", "2.3V DC", "5.5V DC"],
      ["Supply voltage", "2.3V DC...5.5V DC", "2.3V DC", "5.5V DC"]
    ]) {
      assert.deepEqual(
        divide(name, value),
        [
          [`${name} (min)`, min],
          [`${name} (max)`, max]
        ],
        value
      );
    }
  });

  test("a split-supply range has its own names and the voltage of one rail", () => {
    const split = [
      ["Voltage supply range (split, min)", "2.25V DC"],
      ["Voltage supply range (split, max)", "20V DC"]
    ];
    const ordinary = [
      ["Voltage supply range (min)", "4.5V DC"],
      ["Voltage supply range (max)", "40V DC"]
    ];

    assert.deepEqual(divide("Voltage supply range", "± 2.25...20V DC, 4.5...40V DC"), [...split, ...ordinary]);
    assert.deepEqual(divide("Voltage supply range", "4.5...40V DC, ±2.25...±20V DC"), [...ordinary, ...split]);
    assert.deepEqual(divide("Voltage supply range", "±2.25...20V DC"), split);
    assert.deepEqual(divide("Voltage supply range", "4.5...40V DC"), ordinary);
  });

  test("a range in an AC/DC pair keeps its mark (#694)", () => {
    assert.deepEqual(
      splitAcDcRating(attribute("Operating voltage", "90...264V AC, 120...370V DC"))
        .flatMap((half) => divideTmeField(half) ?? [half])
        .map((part) => [part.name, part.value]),
      [
        ["Operating voltage (AC, min)", "90V AC"],
        ["Operating voltage (AC, max)", "264V AC"],
        ["Operating voltage (DC, min)", "120V DC"],
        ["Operating voltage (DC, max)", "370V DC"]
      ]
    );
  });

  test("memory sizes have their kind in the name, a single one too", () => {
    assert.deepEqual(divide("Memory", "128B EEPROM, 224B SRAM, 3500B FLASH"), [
      ["Memory (EEPROM)", "128B"],
      ["Memory (SRAM)", "224B"],
      ["Memory (FLASH)", "3500B"]
    ]);
    assert.deepEqual(divide("Memory", "64kB FLASH"), [["Memory (FLASH)", "64kB"]]);
    assert.deepEqual(divide("Memory", "3.5 kB FLASH, 256kb F-RAM"), [
      ["Memory (FLASH)", "3.5 kB"],
      ["Memory (F-RAM)", "256kb"]
    ]);
  });

  test("anything else stays as it is", () => {
    for (const value of [
      "",
      "5V DC",
      "-40°C",
      "±5%",
      "±15V DC",
      // No unit, or a mark in its place.
      "1...10",
      "2.3...5.5 DC",
      "2.3V...5.5",
      "2.3V DC...5.5V",
      "2.3V AC...5.5V DC",
      "24...240V AC/DC",
      "24...240VAC/DC",
      // Not a minimum and then a maximum, or not known to be.
      "5.5...2.3V DC",
      "-5...-15V DC",
      "100...1kHz",
      "10mA...1V",
      // "±" that is not a split supply.
      "±10...20ppm/°C",
      "± -5...15V DC",
      "5...±15V DC",
      // More than one range of a kind, or a range beside something else.
      "2.7...3.6V DC, 4.5...5.5V DC",
      "0...70°C, 4.5...5.5V DC",
      "± 5...15V DC, 5V DC",
      "2...3...4V",
      "1.8-5.5V DC",
      "1,8...5,5V DC",
      "2.3...5.5V DC (max)",
      "2.3...",
      "SOT23...SOT89",
      // Memories: no kind, the same kind twice, or something that is not a size.
      "224B",
      "FLASH",
      "64kB FLASH, 64kB FLASH",
      "64kB FLASH, 224B",
      "64kB total",
      "32Mx8bit SRAM",
      "10MHz SRAM",
      "astable, monostable"
    ]) {
      assert.equal(divide("Field", value), null, value);
    }
  });

  test("a part is not divided again, and the unit field is kept", () => {
    const parts = [
      attribute("Supply voltage", "± 2.25...20V DC, 4.5...40V DC"),
      attribute("Memory", "128B EEPROM, 224B SRAM")
    ].flatMap((field) => divideTmeField(field) ?? []);

    assert.equal(parts.length, 6);
    assert.deepEqual(
      parts.map((part) => divideTmeField(part)),
      parts.map(() => null)
    );
    assert.deepEqual(
      divideTmeField({ name: "Supply voltage", value: "2.3...5.5V", unit: "V" })?.map((part) => part.unit),
      ["V", "V"]
    );
  });
});

describe("the undivided field beside its parts (#761)", () => {
  const supply = attribute("Supply voltage", "2.3...5.5V DC");
  const min = attribute("Supply voltage (min)", "2.3V DC");
  const max = attribute("Supply voltage (max)", "5.5V DC");
  const mounting = attribute("Mounting", "THT");

  test("it stays only where it is matched", () => {
    assert.deepEqual(divideTmeFields([mounting, supply], () => false), [mounting, min, max]);
    assert.deepEqual(divideTmeFields([mounting, supply], (key) => key === "supply voltage::"), [
      mounting,
      supply,
      min,
      max
    ]);
  });

  test("dividing the result again changes nothing but the undivided field", () => {
    for (const given of [
      [supply, min, max, mounting],
      [min, max, supply, mounting]
    ]) {
      assert.deepEqual(divideTmeFields(given, () => false), [min, max, mounting]);
      assert.deepEqual(divideTmeFields(given, () => true), [supply, min, max, mounting]);
    }

    assert.deepEqual(divideTmeFields([min, max, mounting], () => true), [min, max, mounting]);
  });

  test("an AC/DC half is the undivided field of its own range", () => {
    assert.deepEqual(
      divideTmeFields(
        [attribute("Operating voltage", "90...264V AC, 24V DC")],
        (key) => key === "operating voltage (ac)::"
      ).map((item) => item.name),
      ["Operating voltage (AC)", "Operating voltage (AC, min)", "Operating voltage (AC, max)", "Operating voltage (DC)"]
    );
  });
});
