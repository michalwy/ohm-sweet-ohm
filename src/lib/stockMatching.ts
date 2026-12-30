/**
 * Which stock covers which BOM line (#735), one function for the shortage analysis and for the
 * pre-fill of a new build, so that the two agree.
 *
 * Lines are served in the order they are given, and each takes from its parts in its own order of
 * preference. A line left short then asks the lines served before it to move: one that also fits
 * another part takes that part instead, as long as it keeps everything it has. So
 *
 * - a line is short only when no assignment of the stock covers it and the lines before it,
 * - an earlier line never gives up anything for a later one, only changes parts,
 * - stock on hand is used before incoming stock, and nothing moves unless a line would be short.
 *
 * This is a maximum flow found with augmenting paths. It is exact when every line takes the same
 * amount per step, which is so for the analysis (any amount) and for builds of one part per
 * designator. Lines that take different whole amounts per designator from one part make it a packing
 * problem; there the answer is a good one, never a wrong one, but may miss a rare exact fit.
 *
 * Pure logic only: amounts are integers in the smallest unit (`toStockAmount`), so sums are exact.
 */

/** Decimal places an amount keeps. A stored quantity has up to 30, a product of two up to 60. */
const AMOUNT_SCALE = 60;

/** A plain decimal string (`"2.5"`) as an amount; below zero there is nothing to take, so zero. */
export function toStockAmount(plainDecimal: string): bigint {
  if (plainDecimal.startsWith("-")) return 0n;
  const [integer = "", fraction = ""] = plainDecimal.split(".");
  return BigInt(integer + fraction.slice(0, AMOUNT_SCALE).padEnd(AMOUNT_SCALE, "0"));
}

/** An amount as a plain decimal string, without trailing zeros. */
export function fromStockAmount(amount: bigint): string {
  const digits = amount.toString().padStart(AMOUNT_SCALE + 1, "0");
  const fraction = digits.slice(-AMOUNT_SCALE).replace(/0+$/, "");
  return digits.slice(0, -AMOUNT_SCALE) + (fraction ? `.${fraction}` : "");
}

/** Stock of one part: on hand (at one location, where the caller cares which) or incoming. */
export type StockSource = {
  partId: string;
  sourceLocationId: string | null;
  incoming: boolean;
  amount: bigint;
};

export type StockDemand = {
  required: bigint;
  /** The line takes whole multiples of this from a source; left out, any amount. */
  step?: bigint;
  /** The parts that fit the line, the preferred first. */
  partIds: string[];
};

export type StockTake = {
  partId: string;
  sourceLocationId: string | null;
  incoming: boolean;
  amount: bigint;
};

type Source = Omit<StockSource, "amount"> & { free: bigint; holders: Set<Line> };
type Line = { step: bigint; partIds: string[]; held: Map<Source, bigint> };
type Move = { line: Line; from: Source; to: Source; amount: bigint };

/** One pool of stock and the lines served from it. Add a part's sources before a line that fits it. */
export function createStockMatching() {
  const sourcesByPart = new Map<string, Source[]>();
  const steps = new Set<bigint>();
  // Per step, the sources a line taking that step could get nothing from by any move, so that later
  // lines need not search them again. It stays true for good while all lines take the same step.
  const exhausted = { onHand: new Map<bigint, Set<Source>>(), all: new Map<bigint, Set<Source>>() };

  function hold(line: Line, source: Source, change: bigint): void {
    source.free -= change;
    const amount = (line.held.get(source) ?? 0n) + change;
    if (amount > 0n) {
      line.held.set(source, amount);
      source.holders.add(line);
    } else {
      line.held.delete(source);
      source.holders.delete(line);
    }
  }

  /** The line's sources in order: on hand before incoming, its parts in order, the fullest location first. */
  function sourcesOf(line: Line, withIncoming: boolean): Source[] {
    const inOrder = (incoming: boolean) =>
      line.partIds.flatMap((partId) =>
        (sourcesByPart.get(partId) ?? [])
          .filter((source) => source.incoming === incoming)
          .sort((a, b) => (a.free === b.free ? 0 : a.free > b.free ? -1 : 1))
      );
    return withIncoming ? [...inOrder(false), ...inOrder(true)] : inOrder(false);
  }

  /** Takes as much of `wanted` as is free, source by source, in whole steps; answers how much. */
  function takeFree(line: Line, sources: Source[], wanted: bigint): bigint {
    let taken = 0n;
    for (const source of sources) {
      if (taken >= wanted) break;
      const take = min(wholeSteps(source.free, line.step), wanted - taken);
      if (take > 0n) hold(line, source, take);
      taken += take;
    }
    return taken;
  }

  /**
   * Moves lines off `source` until `needed` is free there, or nothing more can move. Each source is
   * visited once and each line that found no way out is not asked again (`stuck`).
   */
  function makeRoom(
    source: Source,
    needed: bigint,
    withIncoming: boolean,
    search: { visited: Set<Source>; stuck: Set<Line>; moves: Move[] }
  ): void {
    search.visited.add(source);
    for (const line of [...source.holders]) {
      const wanted = () =>
        source.free >= needed
          ? 0n
          : min(line.held.get(source) ?? 0n, stepsUp(needed - source.free, line.step));
      if (wanted() === 0n) return;
      if (search.stuck.has(line)) continue;

      const move = (to: Source) => {
        const amount = min(wanted(), wholeSteps(to.free, line.step));
        if (amount <= 0n) return;
        hold(line, source, -amount);
        hold(line, to, amount);
        search.moves.push({ line, from: source, to, amount });
      };
      const others = sourcesOf(line, withIncoming).filter((other) => !search.visited.has(other));
      others.forEach(move);
      for (const other of others) {
        if (wanted() === 0n) break;
        if (search.visited.has(other)) continue;
        makeRoom(other, wanted(), withIncoming, search);
        move(other);
      }
      if (wanted() > 0n) search.stuck.add(line);
    }
  }

  /** Takes `wanted` by making earlier lines change parts; answers how much that gave. */
  function takeByMoving(line: Line, wanted: bigint, withIncoming: boolean): bigint {
    const knownByStep = withIncoming ? exhausted.all : exhausted.onHand;
    const known = knownByStep.get(line.step) ?? new Set<Source>();
    knownByStep.set(line.step, known);
    const oneStep = steps.size === 1;
    let taken = 0n;
    while (taken < wanted) {
      const visited = new Set(oneStep ? known : []);
      const search = { visited, stuck: new Set<Line>(), moves: [] as Move[] };
      let gained = 0n;
      for (const source of sourcesOf(line, withIncoming)) {
        const missing = wanted - taken - gained;
        if (missing === 0n) break;
        if (search.visited.has(source) || known.has(source)) continue;
        makeRoom(source, missing, withIncoming, search);
        gained += takeFree(line, [source], missing);
      }
      if (gained === 0n) {
        // Moves that did not help are taken back.
        for (const { line: moved, from, to, amount } of search.moves.reverse()) {
          hold(moved, to, -amount);
          hold(moved, from, amount);
        }
        (oneStep ? [...search.visited] : sourcesOf(line, withIncoming)).forEach((source) => known.add(source));
        break;
      }
      taken += gained;
    }
    return taken;
  }

  return {
    addSource({ amount, ...source }: StockSource): void {
      const sources = sourcesByPart.get(source.partId) ?? [];
      sources.push({ ...source, free: amount, holders: new Set() });
      sourcesByPart.set(source.partId, sources);
    },

    /**
     * Serves one more line. The answer reads what the line holds at the moment it is asked: a later
     * line can still change which stock that is, never how much.
     */
    serve({ required, step = 1n, partIds }: StockDemand): () => StockTake[] {
      const line: Line = { step, partIds, held: new Map() };
      steps.add(step);
      let missing = required;
      for (const withIncoming of [false, true]) {
        missing -= takeFree(line, sourcesOf(line, withIncoming), missing);
        if (missing > 0n) missing -= takeByMoving(line, missing, withIncoming);
      }
      return () => {
        const partOrder = new Map(partIds.map((partId, index) => [partId, index]));
        return [...line.held]
          .map(([{ partId, sourceLocationId, incoming }, amount]) => ({
            partId,
            sourceLocationId,
            incoming,
            amount
          }))
          .sort(
            (a, b) =>
              Number(a.incoming) - Number(b.incoming) ||
              partOrder.get(a.partId)! - partOrder.get(b.partId)!
          );
      };
    }
  };
}

function min(a: bigint, b: bigint): bigint {
  return a < b ? a : b;
}

/** The largest multiple of `step` in `amount`. */
function wholeSteps(amount: bigint, step: bigint): bigint {
  return amount - (amount % step);
}

/** The smallest multiple of `step` that covers `amount`. */
function stepsUp(amount: bigint, step: bigint): bigint {
  return wholeSteps(amount + step - 1n, step);
}
