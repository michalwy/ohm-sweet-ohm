import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";

import {
  JOB_CLASSES,
  MAX_HELD_BACK_MS,
  classOfPriority,
  duePriority,
  jobPriority
} from "../../src/server/jobs/jobClasses";

const MINUTE = 60_000;

describe("job classes", () => {
  test("a higher class has a higher priority", () => {
    const priorities = JOB_CLASSES.map(jobPriority);
    assert.deepEqual(priorities, [...priorities].sort((a, b) => b - a));
  });

  test("the limits", () => {
    assert.deepEqual(MAX_HELD_BACK_MS, {
      interactive: null,
      soon: 10 * MINUTE,
      background: 60 * MINUTE,
      housekeeping: 24 * 60 * MINUTE
    });
  });

  test("a job past its limit goes before every class that has not waited, a lower one first", () => {
    const raised = (["soon", "background", "housekeeping"] as const).map((jobClass) =>
      duePriority(jobClass, MAX_HELD_BACK_MS[jobClass]!, 0)
    );

    assert.ok(raised.every((priority) => priority > jobPriority("interactive")));
    assert.deepEqual(raised, [...raised].sort((a, b) => a - b));
    assert.equal(duePriority("interactive", 365 * 24 * 60 * MINUTE, 0), jobPriority("interactive"));
  });

  test("a job is raised a margin before its limit, not earlier", () => {
    assert.equal(duePriority("background", 58 * MINUTE, MINUTE), jobPriority("background"));
    assert.notEqual(duePriority("background", 59 * MINUTE, MINUTE), jobPriority("background"));
  });

  test("a priority says its class, raised or not; a job queued without a class has none", () => {
    for (const jobClass of JOB_CLASSES) {
      assert.equal(classOfPriority(jobPriority(jobClass)), jobClass);
      assert.equal(classOfPriority(duePriority(jobClass, Number.MAX_SAFE_INTEGER, 0)), jobClass);
    }

    assert.equal(classOfPriority(0), null);
  });

  test("the app queues jobs only through jobQueue, which gives each its class", () => {
    const sources = readdirSync("src", { recursive: true, encoding: "utf8" })
      .filter((file) => /\.tsx?$/.test(file) && file !== join("server", "jobs", "jobQueue.ts"))
      .filter((file) => /\bboss\s*\.\s*(send|schedule|insert|upsert)/.test(readFileSync(join("src", file), "utf8")));

    assert.deepEqual(sources, []);
  });
});
