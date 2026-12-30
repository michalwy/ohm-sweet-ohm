import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { divideSupplierValue, readSupplierChoice } from "../../src/server/integrations/supplierChoiceValues";

/** A supplier field read as options of a choice attribute (#695, #763). */

const ATTRIBUTE = "interface";
const labels = ["I2C", "SPI", "UART", "Parallel, 8-bit", "1,5 mm", "I2C / SPI"];

function read(
  sourceValue: string,
  {
    remembered = {},
    allowsSeveralOptions = true,
    furtherValues
  }: { remembered?: Record<string, string>; allowsSeveralOptions?: boolean; furtherValues?: string[] } = {}
) {
  const rememberedFor = (text: string) =>
    remembered[text]
      ? [
          { attributeId: "another", optionId: "other", label: "Other" },
          { attributeId: ATTRIBUTE, optionId: remembered[text], label: remembered[text] }
        ]
      : [];

  return readSupplierChoice(
    { id: ATTRIBUTE, allowsSeveralOptions, choiceOptions: labels.map((label) => ({ id: label, label })) },
    {
      sourceValue,
      rememberedOptions: rememberedFor(sourceValue),
      valueParts: divideSupplierValue(sourceValue, furtherValues).map((part) => ({
        sourceValue: part,
        rememberedOptions: rememberedFor(part)
      }))
    }
  ).map(({ sourceValue: text, option, isRemembered }) => [text, option?.label ?? null, isRemembered]);
}

describe("several supplier values for one choice attribute (#763)", () => {
  test("each value of the reported displays is an option of its own", () => {
    assert.deepEqual(read("I2C, SPI"), [["I2C", "I2C", false], ["SPI", "SPI", false]]);
    assert.deepEqual(read("8bit BUS, I2C, SPI"), [["8bit BUS", null, false], ["I2C", "I2C", false], ["SPI", "SPI", false]]);
    assert.deepEqual(read("8bit BUS, i2c", { remembered: { "8bit BUS": "Parallel, 8-bit" } }), [
      ["8bit BUS", "Parallel, 8-bit", true],
      ["i2c", "I2C", false]
    ]);
  });

  test("the whole text comes first: an option with it, then one remembered for it", () => {
    assert.deepEqual(read("parallel, 8-bit"), [["parallel, 8-bit", "Parallel, 8-bit", false]]);
    assert.deepEqual(read("I2C, SPI", { remembered: { "I2C, SPI": "I2C / SPI", SPI: "UART" } }), [
      ["I2C, SPI", "I2C / SPI", true]
    ]);
  });

  test("a single value and a decimal comma stay whole", () => {
    assert.deepEqual(read("SPI"), [["SPI", "SPI", false]]);
    assert.deepEqual(read("CAN"), [["CAN", null, false]]);
    assert.deepEqual(read("1,5 mm"), [["1,5 mm", "1,5 mm", false]]);
    assert.deepEqual(read("1,5 mm, 2,5 mm"), [["1,5 mm", "1,5 mm", false], ["2,5 mm", null, false]]);
  });

  test("a value given twice counts once, and values after the fifth are read too", () => {
    assert.deepEqual(divideSupplierValue("SPI, I2C,  spi, "), ["SPI", "I2C"]);
    assert.deepEqual(divideSupplierValue("SPI, spi"), ["SPI"]);
    assert.deepEqual(divideSupplierValue("A, B, C, D, E", ["SPI", "a", "UART"]), ["A", "B", "C", "D", "E", "SPI", "UART"]);
    assert.deepEqual(read("A, B, C, D, E", { furtherValues: ["SPI"] }).at(-1), ["SPI", "SPI", false]);
  });

  test("an attribute with one option is matched by the whole text only", () => {
    const one = { allowsSeveralOptions: false };

    assert.deepEqual(read("I2C, SPI", one), [["I2C, SPI", null, false]]);
    assert.deepEqual(read("I2C, SPI", { ...one, remembered: { SPI: "SPI" } }), [["I2C, SPI", null, false]]);
    assert.deepEqual(read("I2C, SPI", { ...one, remembered: { "I2C, SPI": "I2C / SPI" } }), [["I2C, SPI", "I2C / SPI", true]]);
  });
});
