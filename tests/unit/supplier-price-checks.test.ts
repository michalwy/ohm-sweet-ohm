import assert from "node:assert/strict";
import test from "node:test";

import { notAskedAgainMessage, supplierChecksToShow } from "@/app/supplier-price-checks";

const ASKED = "2026-12-30T12:00:00.000Z";
const EARLIER = "2026-12-28T12:00:00.000Z";

function entry(source: "MANUAL" | "DIGIKEY" | "TME", recordedAt: string) {
  return { id: source, supplierId: source, supplierName: source, source, currency: "PLN", supplierSku: null, recordedAt, breaks: [] };
}

function shown(prices: ReturnType<typeof entry>[]) {
  return supplierChecksToShow({ prices, digikeyCheckedAt: null, tmeCheckedAt: ASKED }).tmeCheckedAt;
}

test("no line when the supplier's price was recorded at the last ask", () => {
  assert.equal(shown([entry("TME", ASKED)]), null);
});

test("the line stays when the last ask answered no price", () => {
  assert.equal(shown([entry("TME", EARLIER)]), ASKED);
});

test("the line stays when no price is from that supplier's answer", () => {
  assert.equal(shown([]), ASKED);
  assert.equal(shown([entry("DIGIKEY", ASKED)]), ASKED);
  assert.equal(shown([entry("MANUAL", ASKED)]), ASKED);
});

test("each supplier is judged on its own, and one never asked has no line", () => {
  const result = supplierChecksToShow({
    prices: [entry("DIGIKEY", ASKED)],
    digikeyCheckedAt: ASKED,
    tmeCheckedAt: null
  });
  assert.deepEqual(result, { digikeyCheckedAt: null, tmeCheckedAt: null });
});

test("a refresh says which suppliers were not asked again, and nothing when all were (#871)", () => {
  assert.equal(notAskedAgainMessage([]), null);
  assert.match(notAskedAgainMessage(["TME"]) ?? "", /^TME was asked .* and was not asked again\./);
  assert.match(notAskedAgainMessage(["DIGIKEY", "TME"]) ?? "", /^DigiKey and TME were asked .* and were not asked again\./);
});
