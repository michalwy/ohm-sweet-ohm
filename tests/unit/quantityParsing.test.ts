import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { MAX_NUMBER_LENGTH } from "../../src/lib/plainDecimal.js";
import {
  formatQuantityValue,
  normalizeDisplayUnitSymbol,
  parseNumberValue,
  parseQuantityValue
} from "../../src/lib/quantityParsing.js";
import { DEMO_PRESET_FIXTURE } from "../../src/server/workspaces/demoPresetFixture.js";

const MICRO_SIGN = "\u00b5";
const GREEK_MU = "\u03bc";

/** The base value a text is read as, or the error. */
function read(rawValue: string, baseUnitSymbol: string) {
  const result = parseQuantityValue({ rawValue, baseUnitSymbol });

  return result.ok ? result.baseValue : result.error;
}

describe("parseQuantityValue", () => {
  describe("plain numbers (no prefix, no unit)", () => {
    it("parses integer with unit", () => {
      const result = parseQuantityValue({ rawValue: "100", baseUnitSymbol: "Ω" });
      assert.ok(result.ok);
      assert.equal(result.baseValue, "100");
      assert.equal(result.displayValue, "100 Ω");
    });

    it("parses decimal with unit", () => {
      const result = parseQuantityValue({ rawValue: "1.5", baseUnitSymbol: "V" });
      assert.ok(result.ok);
      assert.equal(result.baseValue, "1.5");
      assert.equal(result.displayValue, "1.5 V");
    });

    it("parses zero", () => {
      const result = parseQuantityValue({ rawValue: "0", baseUnitSymbol: "V" });
      assert.ok(result.ok);
      assert.equal(result.baseValue, "0");
      assert.equal(result.displayValue, "0 V");
    });
  });

  describe("SI prefixes", () => {
    it("parses milli prefix (m)", () => {
      const result = parseQuantityValue({ rawValue: "1mV", baseUnitSymbol: "V" });
      assert.ok(result.ok);
      assert.equal(result.baseValue, "0.001");
      assert.equal(result.displayValue, "1 mV");
    });

    it("parses kilo prefix (k)", () => {
      const result = parseQuantityValue({ rawValue: "10kΩ", baseUnitSymbol: "Ω" });
      assert.ok(result.ok);
      assert.equal(result.baseValue, "10000");
      assert.equal(result.displayValue, "10 kΩ");
    });

    it("parses micro prefix (µ)", () => {
      const result = parseQuantityValue({ rawValue: "100µF", baseUnitSymbol: "F" });
      assert.ok(result.ok);
      assert.equal(result.baseValue, "0.0001");
      assert.equal(result.displayValue, "100 µF");
    });

    it("parses micro prefix (u, alias for µ)", () => {
      const result = parseQuantityValue({ rawValue: "100uF", baseUnitSymbol: "F" });
      assert.ok(result.ok);
      assert.equal(result.baseValue, "0.0001");
      assert.equal(result.displayValue, "100 µF");
    });

    it("parses nano prefix (n)", () => {
      const result = parseQuantityValue({ rawValue: "470nF", baseUnitSymbol: "F" });
      assert.ok(result.ok);
      assert.equal(result.baseValue, "0.00000047");
      assert.equal(result.displayValue, "470 nF");
    });

    it("parses pico prefix (p)", () => {
      const result = parseQuantityValue({ rawValue: "100pF", baseUnitSymbol: "F" });
      assert.ok(result.ok);
      assert.equal(result.baseValue, "0.0000000001");
      assert.equal(result.displayValue, "100 pF");
    });

    it("parses mega prefix (M)", () => {
      const result = parseQuantityValue({ rawValue: "1MΩ", baseUnitSymbol: "Ω" });
      assert.ok(result.ok);
      assert.equal(result.baseValue, "1000000");
      assert.equal(result.displayValue, "1 MΩ");
    });

    it("normalises large value to best prefix", () => {
      const result = parseQuantityValue({ rawValue: "1000", baseUnitSymbol: "Ω" });
      assert.ok(result.ok);
      assert.equal(result.baseValue, "1000");
      assert.equal(result.displayValue, "1 kΩ");
    });
  });

  describe("unit aliases", () => {
    it("accepts 'ohm' as alias for Ω", () => {
      const result = parseQuantityValue({ rawValue: "100 ohm", baseUnitSymbol: "Ω" });
      assert.ok(result.ok);
      assert.equal(result.baseValue, "100");
    });

    it("accepts 'ohms' as alias for Ω", () => {
      const result = parseQuantityValue({ rawValue: "1kohms", baseUnitSymbol: "Ω" });
      assert.ok(result.ok);
      assert.equal(result.baseValue, "1000");
    });
  });

  describe("whitespace handling", () => {
    it("accepts space between value and unit", () => {
      const result = parseQuantityValue({ rawValue: "1 mV", baseUnitSymbol: "V" });
      assert.ok(result.ok);
      assert.equal(result.baseValue, "0.001");
    });

    it("trims leading/trailing whitespace", () => {
      const result = parseQuantityValue({ rawValue: "  10 kΩ  ", baseUnitSymbol: "Ω" });
      assert.ok(result.ok);
      assert.equal(result.baseValue, "10000");
    });
  });

  describe("the attribute's own unit (#623)", () => {
    it("reads a number followed by exactly the base unit as that many base units", () => {
      for (const unit of ["ppm/°C", "nm", "m", "mm", "K", "K/W", "G", "kg", "min", "mAh", "MHz", "µm", "p", "ppm / °C"]) {
        for (const rawValue of [`50${unit}`, `50 ${unit}`]) {
          assert.equal(read(rawValue, unit), "50", rawValue);
        }
      }
    });

    it("keeps a prefix before the base unit", () => {
      assert.equal(read("5 mm", "m"), "0.005");
      assert.equal(read("5 km", "m"), "5000");
      assert.equal(read("5M", "m"), "5000000");
      assert.equal(read("3.95 kK", "K"), "3950");
      assert.equal(read("5k", "K"), "5000");
      assert.equal(read("10k", "Ω"), "10000");
      assert.equal(read("13M", "V/s"), "13000000");
      assert.equal(read("13MV/s", "V/s"), "13000000");
      assert.equal(read("1.5 knm", "nm"), "1500");
    });

    it("accepts another case of the unit, but not of a letter that is also a prefix", () => {
      assert.equal(read("50 ppm/°c", "ppm/°C"), "50");
      assert.equal(read("5 k/W", "K/W"), "5");
      assert.equal(read("5 mHz", "MHz"), "invalid-quantity-unit");
      assert.equal(read("5 MA", "mA"), "invalid-quantity-unit");
      assert.equal(read("5 nm", "Nm"), "invalid-quantity-unit");
    });

    it("still refuses a different unit", () => {
      assert.equal(read("50 ppm", "ppm/°C"), "invalid-quantity-unit");
      assert.equal(read("5 µm", "nm"), "invalid-quantity-unit");
      assert.equal(read("5 min", "m"), "invalid-quantity-unit");
    });
  });

  describe("micro signs", () => {
    it("reads the micro sign, the Greek letter and u as the same prefix", () => {
      for (const micro of [MICRO_SIGN, GREEK_MU, "u"]) {
        assert.deepEqual(
          parseQuantityValue({ rawValue: `10${micro}F`, baseUnitSymbol: "F" }),
          { ok: true, baseValue: "0.00001", displayValue: `10 ${MICRO_SIGN}F` },
          micro
        );
        assert.equal(read(`10${micro}`, "F"), "0.00001", micro);
      }
    });

    it("reads them as the same letter inside the base unit", () => {
      for (const inUnit of [MICRO_SIGN, GREEK_MU]) {
        for (const micro of [MICRO_SIGN, GREEK_MU, "u"]) {
          assert.equal(read(`5 ${micro}A`, `${inUnit}A`), "5");
          assert.equal(read(`13 V/${micro}s`, `V/${inUnit}s`), "13");
        }
      }
    });
  });

  describe("units per second", () => {
    it("converts a value per ms, µs or ns", () => {
      for (const micro of [MICRO_SIGN, GREEK_MU, "u"]) {
        assert.deepEqual(
          parseQuantityValue({ rawValue: `13V/${micro}s`, baseUnitSymbol: "V/s" }),
          { ok: true, baseValue: "13000000", displayValue: "13 MV/s" },
          micro
        );
      }
      assert.equal(read("13 V/µs", "V/s"), "13000000");
      assert.equal(read("0,5 V/µs", "V/s"), "500000");
      assert.equal(read("2 V/ms", "V/s"), "2000");
      assert.equal(read("2 V/ns", "V/s"), "2000000000");
      assert.equal(read("300 mV/µs", "V/s"), "300000");
      assert.equal(read("5 m/ms", "m/s"), "5000");
    });

    it("refuses one for another unit, or for a unit that is not per second", () => {
      assert.equal(read("13 A/µs", "V/s"), "invalid-quantity-unit");
      assert.equal(read("13 V/µs", "V"), "invalid-quantity-unit");
      assert.equal(read("13 V/Ms", "V/s"), "invalid-quantity-unit");
      assert.equal(read("13 V/s", "V/µs"), "invalid-quantity-unit");
    });
  });

  describe("displayed values", () => {
    const numbers = [
      "0", "0.0000000000005", "0.0000000000047", "0.0000000022", "0.000001", "0.005", "0.25", "1", "5",
      "50", "500", "999.999", "1000", "1500", "13000000", "2000000000", "7000000000000"
    ];
    const starterUnits = [
      ...new Set(DEMO_PRESET_FIXTURE.attributes.flatMap(({ baseUnitSymbol }) => baseUnitSymbol ?? []))
    ];
    // Units that look like a prefix, start with one, or are written with a space or a micro sign.
    const awkwardUnits = [
      "K", "G", "p", "n", "u", "k", "M", "%", "mm", "MHz", "kg", "min", "ppm / °C", "1/K", `${MICRO_SIGN}A`,
      `${GREEK_MU}A`, `V/${MICRO_SIGN}s`, `V/${GREEK_MU}s`, "m/s", "Nm"
    ];

    it("read back unchanged for the base units of the starter dictionaries, and awkward ones", () => {
      assert.ok(["ppm/°C", "nm", "m", "V/s", "Ω"].every((unit) => starterUnits.includes(unit)));

      for (const baseUnitSymbol of [...starterUnits, ...awkwardUnits]) {
        for (const number of numbers.flatMap((value) => [value, `-${value}`])) {
          const typed = parseQuantityValue({ rawValue: number, baseUnitSymbol });

          assert.ok(typed.ok);
          assert.deepEqual(
            parseQuantityValue({ rawValue: typed.displayValue, baseUnitSymbol }),
            typed,
            `${number} in ${baseUnitSymbol}, shown as ${typed.displayValue}`
          );
        }
      }
    });
  });

  describe("error cases", () => {
    it("returns error for empty string", () => {
      const result = parseQuantityValue({ rawValue: "", baseUnitSymbol: "V" });
      assert.ok(!result.ok);
    });

    it("returns error for non-numeric text", () => {
      const result = parseQuantityValue({ rawValue: "abc", baseUnitSymbol: "V" });
      assert.ok(!result.ok);
    });

    it("returns error for wrong unit", () => {
      const result = parseQuantityValue({ rawValue: "1A", baseUnitSymbol: "V" });
      assert.ok(!result.ok);
    });
  });
});

describe("the display unit (#625)", () => {
  function show(rawValue: string, baseUnitSymbol: string, displayUnitSymbol: string | null) {
    const result = parseQuantityValue({ rawValue, baseUnitSymbol, displayUnitSymbol });

    assert.ok(result.ok, `${rawValue} in ${baseUnitSymbol}`);
    return [result.baseValue, result.displayValue];
  }

  it("is what every value is shown in, whatever unit it was typed in", () => {
    for (const typed of ["13000000", "13M", "13 V/µs", "13 MV/s", "13000 V/ms"]) {
      assert.deepEqual(show(typed, "V/s", "V/µs"), ["13000000", "13 V/µs"], typed);
    }
    assert.deepEqual(show("1500", "ppm/°C", "ppm/°C"), ["1500", "1500 ppm/°C"]);
    assert.deepEqual(show("0.5", "ppm/°C", "ppm/°C"), ["0.5", "0.5 ppm/°C"]);
    assert.deepEqual(show("5 m", "m", "mm"), ["5", "5000 mm"]);
    assert.deepEqual(show("2 V/s", "V/s", "V/µs"), ["2", "0.000002 V/µs"]);
    assert.deepEqual(show("0", "V/s", "V/µs"), ["0", "0 V/µs"]);
  });

  it("does not change what a number typed alone means", () => {
    assert.deepEqual(show("5", "m", "mm"), ["5", "5000 mm"]);
  });

  it("left empty keeps the automatic prefix", () => {
    assert.deepEqual(show("13 V/µs", "V/s", null), ["13000000", "13 MV/s"]);
    assert.deepEqual(show("10000", "Ω", null), ["10000", "10 kΩ"]);
    assert.equal(formatQuantityValue({ baseValue: "0.000000047", baseUnitSymbol: "F" }), "47 nF");
  });

  it("reads back as the same value", () => {
    for (const [baseUnitSymbol, displayUnitSymbol] of [
      ["V/s", "V/µs"], ["V/s", "kV/ms"], ["ppm/°C", "ppm/°C"], ["m", "mm"], ["m", "m"], ["Ω", "kΩ"],
      ["Ω", "ohm"], ["Hz", "MHz"], ["mm", "mm"], ["%", "%"], ["K", "K"], ["K", "mK"]
    ]) {
      for (const baseValue of ["0", "0.0000000047", "0.25", "1", "999.999", "1500", "-13000000"]) {
        const displayValue = formatQuantityValue({ baseValue, baseUnitSymbol, displayUnitSymbol });

        assert.deepEqual(show(displayValue, baseUnitSymbol, displayUnitSymbol), [baseValue, displayValue]);
      }
    }
  });

  it("is a unit the attribute's values can be typed in", () => {
    assert.equal(normalizeDisplayUnitSymbol({ displayUnitSymbol: ` V/${GREEK_MU}s `, baseUnitSymbol: "V/s" }), "V/µs");
    for (const [displayUnitSymbol, baseUnitSymbol] of [
      ["V/µs", "V"], ["inch", "m"], ["k", "Ω"], ["m", "V"], ["", "V"], ["5 V", "V"], ["V/s", "V/µs"]
    ]) {
      assert.throws(
        () => normalizeDisplayUnitSymbol({ displayUnitSymbol, baseUnitSymbol }),
        { message: "invalid-display-unit" },
        `${displayUnitSymbol} for ${baseUnitSymbol}`
      );
    }
  });

  it("of every starter attribute can be read", () => {
    const shown = DEMO_PRESET_FIXTURE.attributes.filter(({ displayUnitSymbol }) => displayUnitSymbol);

    assert.deepEqual(
      shown.map(({ name, displayUnitSymbol }) => [name, displayUnitSymbol]),
      [["Temperature Coefficient", "ppm/°C"], ["Slew Rate", "V/µs"]]
    );
    for (const { baseUnitSymbol, displayUnitSymbol } of shown) {
      normalizeDisplayUnitSymbol({ displayUnitSymbol: displayUnitSymbol!, baseUnitSymbol: baseUnitSymbol! });
    }
  });
});

describe("parseQuantityValue with DC or AC (#692)", () => {
  const accepted: Array<[string, string, string, string]> = [
    ["50V DC", "V", "50", "50 V"],
    ["50 VDC", "V", "50", "50 V"],
    ["50vdc", "V", "50", "50 V"],
    ["50 V Dc", "V", "50", "50 V"],
    ["1kV DC", "V", "1000", "1 kV"],
    ["250V AC", "V", "250", "250 V"],
    ["6,3V DC", "V", "6.3", "6.3 V"],
    ["20mA DC", "A", "0.02", "20 mA"],
    ["2 Aac", "A", "2", "2 A"]
  ];

  for (const [rawValue, baseUnitSymbol, baseValue, displayValue] of accepted) {
    it(`reads "${rawValue}" and reads its shown value back`, () => {
      const result = parseQuantityValue({ rawValue, baseUnitSymbol });
      assert.deepEqual(result, { ok: true, baseValue, displayValue });
      assert.deepEqual(parseQuantityValue({ rawValue: displayValue, baseUnitSymbol }), result);
    });
  }

  const refused: Array<[string, string]> = [
    ["63V AC, 100V DC", "V"],
    ["4.5...16V DC", "V"],
    ["50 DC", "V"],
    ["1k DC", "V"],
    ["1m AC", "A"],
    ["50V D C", "V"],
    ["50V DC AC", "V"],
    ["50A DC", "V"],
    ["50Hz AC", "Hz"],
    ["10Ω DC", "Ω"],
    ["5 DC", "%"]
  ];

  for (const [rawValue, baseUnitSymbol] of refused) {
    it(`refuses "${rawValue}" for ${baseUnitSymbol}`, () => {
      assert.equal(parseQuantityValue({ rawValue, baseUnitSymbol }).ok, false);
    });
  }
});

describe("the length of a typed value", () => {
  const longest = `0.${"0".repeat(MAX_NUMBER_LENGTH - 3)}1`;

  it("a number of MAX_NUMBER_LENGTH characters is read, a longer one is refused", () => {
    assert.deepEqual(parseNumberValue({ rawValue: ` ${longest} ` }), { ok: true, value: longest, displayValue: longest });
    assert.deepEqual(parseNumberValue({ rawValue: `${longest}0` }), { ok: false, error: "invalid-number-value" });
  });

  it("the same for a quantity, whose unit counts", () => {
    assert.equal(read(longest, "V"), longest);
    assert.equal(read(`${longest.slice(1)}V`, "V"), longest);
    assert.equal(read(`${longest}V`, "V"), "invalid-quantity-value");
    assert.equal(read(`1${" ".repeat(MAX_NUMBER_LENGTH)}V`, "V"), "1", "spaces between are taken as one");
  });

  it("a stored value is shown whatever its length, without the zeros at its end", () => {
    const decimals = `${"0".repeat(300)}5`;
    assert.equal(formatQuantityValue({ baseValue: `1.${decimals}${"0".repeat(300)}`, baseUnitSymbol: "V" }), `1.${decimals} V`);
    assert.equal(formatQuantityValue({ baseValue: `1.${"0".repeat(300)}`, baseUnitSymbol: "V" }), "1 V");
  });
});

describe("parseNumberValue", () => {
  it("parses integer", () => {
    const result = parseNumberValue({ rawValue: "100" });
    assert.ok(result.ok);
    assert.equal(result.value, "100");
    assert.equal(result.displayValue, "100");
  });

  it("parses decimal", () => {
    const result = parseNumberValue({ rawValue: "1.5" });
    assert.ok(result.ok);
    assert.equal(result.value, "1.5");
  });

  it("parses negative number", () => {
    const result = parseNumberValue({ rawValue: "-10" });
    assert.ok(result.ok);
    assert.equal(result.value, "-10");
  });

  it("normalises comma decimal separator", () => {
    const result = parseNumberValue({ rawValue: "1,5" });
    assert.ok(result.ok);
    assert.equal(result.value, "1.5");
  });

  it("trims whitespace", () => {
    const result = parseNumberValue({ rawValue: "  42  " });
    assert.ok(result.ok);
    assert.equal(result.value, "42");
  });

  it("returns error for empty string", () => {
    const result = parseNumberValue({ rawValue: "" });
    assert.ok(!result.ok);
  });

  it("returns error for non-numeric text", () => {
    const result = parseNumberValue({ rawValue: "abc" });
    assert.ok(!result.ok);
  });

  it("returns error for number with unit", () => {
    const result = parseNumberValue({ rawValue: "1kΩ" });
    assert.ok(!result.ok);
  });
});
