import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import { after, describe, test } from "node:test";

import { prisma } from "../../src/server/db/prisma";
import { consumeRateLimit, setRateLimitNamespace } from "../../src/server/db/rateLimits";
import { uniqueSuffix } from "./apiFixtures";

/**
 * Limits kept in the database (#550): the rules the in-memory limiter of #325/#536 had, now shared
 * by every copy of the app. Two copies at once are `replicas.test.ts`.
 */

const namespace = `rate-limits-test-${uniqueSuffix()}:`;
setRateLimitNamespace(namespace);

after(async () => {
  await prisma.rateLimitWindow.deleteMany({ where: { key: { startsWith: namespace } } });
});

describe("database rate limits (#550)", () => {
  test("`limit` events per key per window; other keys count apart", async () => {
    const rule = { limit: 2, windowMs: 60_000 };

    assert.equal(await consumeRateLimit("a", rule), true);
    assert.equal(await consumeRateLimit("a", rule), true);
    assert.equal(await consumeRateLimit("a", rule), false);
    assert.equal(await consumeRateLimit("a", rule), false, "a refused event does not open the window again");
    assert.equal(await consumeRateLimit("b", rule), true);
  });

  test("a new window starts once the old one has passed", async () => {
    const rule = { limit: 1, windowMs: 1000 };

    assert.equal(await consumeRateLimit("short", rule), true);
    assert.equal(await consumeRateLimit("short", rule), false);
    await sleep(1100);
    assert.equal(await consumeRateLimit("short", rule), true);
    assert.equal(await consumeRateLimit("short", rule), false);
  });

  test("events at the same moment never take more than the limit", async () => {
    const rule = { limit: 5, windowMs: 60_000 };
    const answers = await Promise.all(Array.from({ length: 20 }, () => consumeRateLimit("burst", rule)));

    assert.equal(answers.filter(Boolean).length, 5);
  });

  test("windows older than a day are pruned when a new window starts", async () => {
    const stale = `${namespace}stale`;

    await prisma.rateLimitWindow.create({
      data: { key: stale, windowStart: new Date(Date.now() - 2 * 24 * 60 * 60 * 1000), count: 3 }
    });
    assert.equal(await consumeRateLimit("fresh", { limit: 1, windowMs: 60_000 }), true);
    assert.equal(await prisma.rateLimitWindow.count({ where: { key: stale } }), 0);
  });

  test("a rule longer than a day or without a limit is refused", async () => {
    await assert.rejects(consumeRateLimit("x", { limit: 1, windowMs: 2 * 24 * 60 * 60 * 1000 }), /invalid-rate-limit-rule/);
    await assert.rejects(consumeRateLimit("x", { limit: 0, windowMs: 1000 }), /invalid-rate-limit-rule/);
  });
});
