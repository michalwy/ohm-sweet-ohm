import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  createStockMatching,
  fromStockAmount,
  toStockAmount,
  type StockDemand,
  type StockTake
} from "../../src/lib/stockMatching";

type Stock = Record<string, number | { onHand?: number; incoming?: number }>;

/** Serves the lines in order from the stock and says what each ends up with, `part` or `part (incoming)`. */
function match(stock: Stock, demands: { required: number; step?: number; partIds: string[] }[]) {
  const pool = createStockMatching();
  for (const [partId, value] of Object.entries(stock)) {
    const { onHand = 0, incoming = 0 } = typeof value === "number" ? { onHand: value } : value;
    pool.addSource({ partId, sourceLocationId: null, incoming: false, amount: BigInt(onHand) });
    pool.addSource({ partId, sourceLocationId: null, incoming: true, amount: BigInt(incoming) });
  }
  const served = demands.map(({ required, step, partIds }) => {
    const demand: StockDemand = { required: BigInt(required), partIds };
    return pool.serve(step === undefined ? demand : { ...demand, step: BigInt(step) });
  });
  return served.map((takes) => Object.fromEntries(takes().map((take) => [label(take), Number(take.amount)])));
}

function label(take: StockTake): string {
  return take.incoming ? `${take.partId} (incoming)` : take.partId;
}

describe("matching BOM lines to stock (#735)", () => {
  test("a line several parts fit leaves the part a pinned line needs", () => {
    assert.deepEqual(
      match({ A: 5, B: 5 }, [
        { required: 5, partIds: ["A", "B"] },
        { required: 5, partIds: ["A"] }
      ]),
      [{ B: 5 }, { A: 5 }]
    );
  });

  test("lines whose parts only overlap are covered where one assignment does it", () => {
    assert.deepEqual(
      match({ A: 5, B: 5, C: 5 }, [
        { required: 5, partIds: ["B", "C"] },
        { required: 5, partIds: ["A", "B"] },
        { required: 5, partIds: ["A"] }
      ]),
      [{ C: 5 }, { B: 5 }, { A: 5 }]
    );
  });

  test("nothing moves when no line would be short, and only as much as is missing otherwise", () => {
    assert.deepEqual(
      match({ A: 10, B: 10 }, [
        { required: 5, partIds: ["A", "B"] },
        { required: 5, partIds: ["A"] }
      ]),
      [{ A: 5 }, { A: 5 }]
    );
    assert.deepEqual(
      match({ A: 7, B: 10 }, [
        { required: 5, partIds: ["A", "B"] },
        { required: 5, partIds: ["A"] }
      ]),
      [{ A: 2, B: 3 }, { A: 5 }]
    );
  });

  test("when stock is short, the earlier line keeps what it has", () => {
    assert.deepEqual(
      match({ A: 5, B: 2 }, [
        { required: 5, partIds: ["A", "B"] },
        { required: 5, partIds: ["A"] }
      ]),
      [{ A: 3, B: 2 }, { A: 2 }]
    );
  });

  test("on-hand stock comes first; incoming stock covers a line that can wait for it", () => {
    assert.deepEqual(
      match({ A: { onHand: 5, incoming: 5 }, B: 5 }, [
        { required: 5, partIds: ["A", "B"] },
        { required: 5, partIds: ["A"] }
      ]),
      [{ B: 5 }, { A: 5 }],
      "the first line moves to B on hand rather than the second waiting"
    );
    assert.deepEqual(
      match({ A: 5, B: { incoming: 5 } }, [
        { required: 5, partIds: ["A", "B"] },
        { required: 5, partIds: ["A"] }
      ]),
      [{ "B (incoming)": 5 }, { A: 5 }]
    );
  });

  test("a less certain tier is taken only for what the lower ones cannot give, of any part (#749)", () => {
    const pool = createStockMatching();
    const add = (partId: string, amount: number, source: { incoming: boolean; tier?: number; buildId?: string }) =>
      pool.addSource({ partId, sourceLocationId: null, amount: BigInt(amount), ...source });
    add("A", 9, { incoming: true, tier: 3, buildId: "short" });
    add("A", 2, { incoming: true, tier: 2, buildId: "complete" });
    add("B", 3, { incoming: true });
    add("B", 1, { incoming: false });
    const read = (takes: () => StockTake[]) =>
      takes().map((take) => [take.partId, take.buildId ?? (take.incoming ? "incoming" : "on hand"), Number(take.amount)]);

    const either = pool.serve({ required: 6n, partIds: ["A", "B"] });
    assert.deepEqual(read(either), [
      ["B", "on hand", 1],
      ["A", "complete", 2],
      ["B", "incoming", 3]
    ]);

    // A line only B fits makes the first one move up to the last tier, which covers both.
    const pinned = pool.serve({ required: 4n, partIds: ["B"] });
    assert.deepEqual(read(pinned), [
      ["B", "on hand", 1],
      ["B", "incoming", 3]
    ]);
    assert.deepEqual(read(either).map(([, from, amount]) => [from, amount]).sort(), [
      ["complete", 2],
      ["short", 4]
    ]);
  });

  test("whole designators: a source gives and gets multiples of the line's own quantity", () => {
    // 5 of A and 5 of B hold two designators of 2 each, not five.
    assert.deepEqual(match({ A: 5, B: 5 }, [{ required: 10, step: 2, partIds: ["A", "B"] }]), [{ A: 4, B: 4 }]);
    // Two lines of 1 make room for one designator of 2.
    assert.deepEqual(
      match({ A: 2, B: 2 }, [
        { required: 1, step: 1, partIds: ["A", "B"] },
        { required: 1, step: 1, partIds: ["A", "B"] },
        { required: 2, step: 2, partIds: ["A"] }
      ]),
      [{ B: 1 }, { B: 1 }, { A: 2 }]
    );
    // A move that does not free a whole designator is taken back.
    assert.deepEqual(
      match({ A: 2, B: 1 }, [
        { required: 2, step: 1, partIds: ["A", "B"] },
        { required: 2, step: 2, partIds: ["A"] }
      ]),
      [{ A: 2 }, {}]
    );
  });

  test("the best-stocked location comes first", () => {
    const pool = createStockMatching();
    pool.addSource({ partId: "A", sourceLocationId: "small", incoming: false, amount: 2n });
    pool.addSource({ partId: "A", sourceLocationId: "large", incoming: false, amount: 7n });
    const takes = pool.serve({ required: 8n, partIds: ["A"] });
    assert.deepEqual(
      takes().map((take) => [take.sourceLocationId, take.amount]),
      [
        ["large", 7n],
        ["small", 1n]
      ]
    );
  });

  test("random stock and lines: always as much as any assignment covers, and never more than there is", () => {
    const random = createRandom(735);
    const parts = ["A", "B", "C", "D", "E"];
    for (let round = 0; round < 3_000; round += 1) {
      // The same quantity per designator on every line: whole pieces, or pairs.
      const step = 1 + random(2);
      const stock = Object.fromEntries(
        parts.map((part) => [part, { onHand: random(8), incoming: random(3) === 0 ? random(8) : 0 }])
      );
      const demands = Array.from({ length: 1 + random(6) }, () => ({
        required: step * (1 + random(5)),
        step,
        partIds: parts.filter(() => random(2) === 0)
      }));
      const result = match(stock, demands);
      const context = JSON.stringify({ stock, demands, result });

      for (const part of parts) {
        const used = (key: string) => result.reduce((total, line) => total + (line[key] ?? 0), 0);
        assert.ok(used(part) <= stock[part]!.onHand, context);
        assert.ok(used(`${part} (incoming)`) <= stock[part]!.incoming, context);
      }
      // Every first k lines get the most any assignment gives them, so an earlier line comes first.
      const covered = result.map((line) => Object.values(line).reduce((total, amount) => total + amount, 0));
      const whole = (amount: number) => amount - (amount % step);
      for (let count = 1; count <= demands.length; count += 1) {
        assert.equal(
          covered.slice(0, count).reduce((total, amount) => total + amount, 0),
          mostCoverable(demands.slice(0, count), (part) => whole(stock[part]!.onHand) + whole(stock[part]!.incoming)),
          context
        );
      }
      const onHand = result.reduce(
        (total, line) => total + parts.reduce((sum, part) => sum + (line[part] ?? 0), 0),
        0
      );
      assert.equal(onHand, mostCoverable(demands, (part) => whole(stock[part]!.onHand)), context);
      result.forEach((line, index) => {
        assert.ok(covered[index]! <= demands[index]!.required, context);
        for (const [key, amount] of Object.entries(line)) {
          assert.ok(demands[index]!.partIds.includes(key.slice(0, 1)) && amount % step === 0, context);
        }
      });
    }
  });

  test("random lines of different quantities per designator stay within the stock and in whole designators", () => {
    const random = createRandom(418);
    const parts = ["A", "B", "C"];
    for (let round = 0; round < 2_000; round += 1) {
      const stock = Object.fromEntries(parts.map((part) => [part, random(12)]));
      const demands = Array.from({ length: 1 + random(5) }, () => {
        const step = 1 + random(3);
        return { required: step * (1 + random(4)), step, partIds: parts.filter(() => random(2) === 0) };
      });
      const result = match(stock, demands);
      const context = JSON.stringify({ stock, demands, result });
      for (const part of parts) {
        assert.ok(result.reduce((total, line) => total + (line[part] ?? 0), 0) <= stock[part]!, context);
      }
      result.forEach((line, index) => {
        const amounts = Object.values(line);
        assert.ok(amounts.every((amount) => amount > 0 && amount % demands[index]!.step === 0), context);
        assert.ok(amounts.reduce((total, amount) => total + amount, 0) <= demands[index]!.required, context);
      });
    }
  });

  test("amounts are exact decimals", () => {
    assert.equal(fromStockAmount(toStockAmount("0.1") + toStockAmount("0.2")), "0.3");
    assert.equal(fromStockAmount(toStockAmount("1500")), "1500");
    assert.equal(fromStockAmount(toStockAmount("0.000000000000000000000000000001")), "0.000000000000000000000000000001");
    assert.equal(toStockAmount("-3"), 0n);
    assert.equal(fromStockAmount(0n), "0");
  });
});

/**
 * The most that any assignment covers, by the max-flow min-cut theorem: the least, over every set of
 * parts, of the stock of those parts plus what the lines need that fit a part outside the set.
 */
function mostCoverable(
  demands: { required: number; partIds: string[] }[],
  stockOf: (partId: string) => number
): number {
  const parts = [...new Set(demands.flatMap((demand) => demand.partIds))];
  let least = Infinity;
  for (let subset = 0; subset < 2 ** parts.length; subset += 1) {
    const inside = parts.filter((_, index) => subset & (1 << index));
    const stock = inside.reduce((total, part) => total + stockOf(part), 0);
    const open = demands.filter((demand) => demand.partIds.some((part) => !inside.includes(part)));
    least = Math.min(least, stock + open.reduce((total, demand) => total + demand.required, 0));
  }
  return least;
}

/** A repeatable random generator (mulberry32): `random(n)` is a whole number from 0 below n. */
function createRandom(seed: number): (below: number) => number {
  let state = seed;
  return (below) => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return Math.floor((((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296) * below);
  };
}
