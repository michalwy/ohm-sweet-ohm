import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { afterEach, describe, mock, test } from "node:test";

import { flushTelemetry, reportError } from "../../src/server/telemetry/telemetry";
import { readTelemetrySettings } from "../../src/server/telemetry/telemetrySettings";

/**
 * An installation that nobody set up for it sends nothing, to anybody (#657, ADR 0054; the owner's rule):
 * telemetry is off by default, has no default address, and no provider's address is in this repository.
 */

const COMPLETE = {
  OSO_TELEMETRY: "errors",
  OSO_TELEMETRY_URL: "https://errors.example.com/",
  OSO_TELEMETRY_TOKEN: "token-of-the-project",
  OSO_TELEMETRY_UNIT: "workshop"
};

const SETTINGS = Object.keys(COMPLETE);

afterEach(() => {
  mock.restoreAll();
  clearSettings();
});

function clearSettings() {
  for (const setting of SETTINGS) delete process.env[setting];
}

/** How many requests leave when an error is reported in this environment. */
async function requestsWith(env: Record<string, string>) {
  mock.restoreAll();
  const fetched = mock.method(globalThis, "fetch", async () => new Response("{}"));
  mock.method(console, "warn", () => undefined);
  clearSettings();
  Object.assign(process.env, env);

  reportError(new Error("something broke"));
  await flushTelemetry(1_000);

  return fetched.mock.callCount();
}

describe("telemetry that is not configured", () => {
  test("sends nothing without settings, when off, and when any of them is missing or wrong", async () => {
    assert.equal(await requestsWith({}), 0);
    assert.equal(await requestsWith({ ...COMPLETE, OSO_TELEMETRY: "off" }), 0);
    assert.equal(await requestsWith({ ...COMPLETE, OSO_TELEMETRY: "" }), 0);
    assert.equal(await requestsWith({ OSO_TELEMETRY: "errors" }), 0);
    assert.equal(await requestsWith({ ...COMPLETE, OSO_TELEMETRY_URL: "" }), 0);
    assert.equal(await requestsWith({ ...COMPLETE, OSO_TELEMETRY_TOKEN: "" }), 0);
    // The other half of the proof: the same call does send once everything is there.
    assert.equal(await requestsWith(COMPLETE), 1);
  });

  test("a wrong setting is named, without its value, and leaves reporting off", () => {
    const wrong = {
      OSO_TELEMETRY: "everything",
      OSO_TELEMETRY_URL: "https://user:SECRET@errors.example.com",
      OSO_TELEMETRY_TOKEN: "SECRET with spaces",
      OSO_TELEMETRY_UNIT: "SECRET of Jan"
    };

    for (const [setting, value] of Object.entries(wrong)) {
      const { settings, problem } = readTelemetrySettings({ ...COMPLETE, [setting]: value });

      assert.equal(settings, null, setting);
      assert.equal(problem?.setting, setting);
      assert.ok(!JSON.stringify(problem).includes("SECRET"));
    }

    for (const url of ["errors.example.com", "ftp://errors.example.com", "https://errors.example.com/?a=1", "https://a.example/#b"]) {
      assert.equal(readTelemetrySettings({ ...COMPLETE, OSO_TELEMETRY_URL: url }).problem?.setting, "OSO_TELEMETRY_URL", url);
    }
  });

  test("off is no problem, and a complete configuration is read", () => {
    assert.deepEqual(readTelemetrySettings({}), { settings: null, problem: null });
    assert.deepEqual(readTelemetrySettings({ OSO_TELEMETRY: "off", OSO_TELEMETRY_URL: "nonsense" }), {
      settings: null,
      problem: null
    });
    assert.deepEqual(readTelemetrySettings(COMPLETE), {
      settings: { url: "https://errors.example.com", token: "token-of-the-project", unit: "workshop" },
      problem: null
    });
    assert.equal(readTelemetrySettings({ ...COMPLETE, OSO_TELEMETRY_UNIT: "" }).settings?.unit, "unnamed");
  });

  test("no file of this repository holds a provider's address or a token of one", () => {
    // Put together here, so that this file does not hold them either.
    const provider = ["post", "hog"].join("");
    const forbidden = new RegExp(`${provider}\\.com|\\bph[cxs]_[A-Za-z0-9]{8}|sentry\\.io`, "i");
    const files = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], { encoding: "utf8" })
      .split("\0")
      .filter((file) => file && !/\.(?:png|ico|woff2?|jpg|webp)$/.test(file) && file !== "pnpm-lock.yaml");

    assert.ok(files.length > 500, "no files found");
    assert.ok(forbidden.test(`https://eu.i.${provider}.com`));

    for (const file of files) {
      let text: string;

      try {
        text = readFileSync(file, "utf8");
      } catch {
        // Deleted in the working tree.
        continue;
      }

      assert.ok(!forbidden.test(text), `${file} holds the address or the token of a provider of telemetry`);
    }
  });
});
