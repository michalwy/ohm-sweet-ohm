import assert from "node:assert/strict";
import { afterEach, describe, test } from "node:test";

import { BrowserErrorsReporter } from "../../src/app/browser-errors-reporter";
import { createBrowserErrors, describeBrowserError, type BrowserErrorsWindow } from "../../src/app/browser-errors";
import type { BrowserErrorBody } from "../../src/lib/browserErrorForm";

/** What a page sends of its browser's errors, when, and where to (#658, ADR 0054). */

const ORIGIN = "https://workshop.example.com";
const SCRIPT = `${ORIGIN}/_next/static/chunks/0a1b~2-c_3.js`;
const VALUE = "VALUE-SOMEBODY-TYPED";

function errorWith(message: string, stack: string, type: new (message: string) => Error = TypeError) {
  const error = new type(message);
  error.stack = stack;

  return error;
}

const ofOurs = (message = "It broke") => errorWith(message, `TypeError: ${message}\n    at t (${SCRIPT}:1:42)`);

function openPage(pathname: string, answer: () => Promise<{ ok: boolean }> = async () => ({ ok: true })) {
  const sent: { path: string; init: RequestInit; body: BrowserErrorBody }[] = [];
  const listeners: Record<string, (event: { error: unknown; reason: unknown }) => void> = {};
  const location = { origin: ORIGIN, pathname };
  const page = {
    location,
    addEventListener: (type: string, listener: (typeof listeners)[string]) => {
      listeners[type] = listener;
    },
    fetch: (path: string, init: RequestInit) => {
      sent.push({ path, init, body: JSON.parse(String(init.body)) as BrowserErrorBody });
      return answer();
    }
  } as unknown as BrowserErrorsWindow;
  const errors = createBrowserErrors(() => page);
  const happens = (error: unknown) => {
    listeners.error?.({ error, reason: undefined });
    listeners.unhandledrejection?.({ error: undefined, reason: error });
  };

  return { errors, sent, listeners, location, happens };
}

describe("the errors of a browser (#658)", () => {
  const settings = ["OSO_TELEMETRY", "OSO_TELEMETRY_URL", "OSO_TELEMETRY_TOKEN"];
  afterEach(() => settings.forEach((setting) => delete process.env[setting]));

  test("a page gets nothing that reports, unless the installation reports errors", () => {
    assert.equal(BrowserErrorsReporter(), null);
    process.env.OSO_TELEMETRY = "errors";
    assert.equal(BrowserErrorsReporter(), null);
    process.env.OSO_TELEMETRY_URL = "https://errors.example.com";
    process.env.OSO_TELEMETRY_TOKEN = "token";
    assert.notEqual(BrowserErrorsReporter(), null);
  });

  test("a page where it was not turned on listens to nothing and sends nothing", () => {
    const { errors, sent, listeners, happens } = openPage("/w/jan/parts");

    happens(ofOurs());
    errors.pageBroke(ofOurs());
    assert.deepEqual([sent.length, Object.keys(listeners).length], [0, 0]);
  });

  test("an error goes to the installation's own address, with the pattern of the page, once", () => {
    const { errors, sent, happens } = openPage("/w/jan-kowalski/parts");

    errors.turnOn();
    errors.turnOn();
    // As an error and as a refused promise: the same one.
    happens(ofOurs(VALUE));

    assert.equal(sent.length, 1);
    assert.equal(sent[0].path, "/api/browser-errors");
    assert.deepEqual(sent[0].body, {
      build: "",
      route: "/w/[workspaceSlug]/parts",
      errors: [
        {
          type: "TypeError",
          code: null,
          message: null,
          places: [{ file: "_next/static/chunks/0a1b~2-c_3.js", line: 1, column: 42 }]
        }
      ]
    });
  });

  test("pages of people who are not signed in report nothing, also after signing out", () => {
    const { errors, sent, location, happens } = openPage("/w/jan/parts");
    errors.turnOn();

    for (const path of ["/sign-in", "/sign-up", "/signed-out", "/join/token", "/oauth/authorize", "/", "/nothing"]) {
      location.pathname = path;
      happens(ofOurs());
      errors.pageBroke(ofOurs());
    }

    assert.equal(sent.length, 0);
    location.pathname = "/workspaces";
    happens(ofOurs());
    assert.equal(sent.length, 1);
  });

  test("somebody else's script, a request given up and the server's own error are not reported", () => {
    const { errors, sent, happens } = openPage("/w/jan/parts");
    const cancelled = ofOurs();
    cancelled.name = "AbortError";
    errors.turnOn();

    happens(errorWith("x", "TypeError: x\n    at t (chrome-extension://abc/_next/static/chunks/a.js:1:42)"));
    happens(errorWith("x", "TypeError: x\n    at t (https://other.example.com/_next/static/chunks/a.js:1:42)"));
    happens(VALUE);
    happens(null);
    happens(cancelled);
    errors.pageBroke(Object.assign(ofOurs(), { digest: "123" }));
    assert.equal(sent.length, 0);

    // What broke our own page is ours, wherever it comes from.
    errors.pageBroke(errorWith("x", ""));
    assert.equal(sent.length, 1);
  });

  test("one page reports five at most, and none after it was refused", async () => {
    const many = openPage("/w/jan/parts");
    many.errors.turnOn();
    for (let line = 1; line < 20; line += 1) {
      many.happens(errorWith("x", `TypeError: x\n    at t (${SCRIPT}:${line}:1)`));
    }
    assert.equal(many.sent.length, 5);

    for (const answer of [async () => ({ ok: false }), async () => Promise.reject(new Error("offline"))]) {
      const { errors, sent, happens } = openPage("/w/jan/parts", answer);
      errors.turnOn();
      happens(errorWith("x", `TypeError: x\n    at t (${SCRIPT}:1:1)`));
      await new Promise((resolve) => setImmediate(resolve));
      happens(errorWith("x", `TypeError: x\n    at t (${SCRIPT}:2:1)`));
      // Being offline for a moment is no refusal.
      assert.equal(sent.length, (await answer().catch(() => null)) ? 1 : 2);
    }
  });

  test("the calls are read as Chrome, Firefox and Safari write them, never from the message", () => {
    const places = (error: Error) => describeBrowserError(error, ORIGIN)[0].places.map(({ line, column }) => [line, column]);

    assert.deepEqual(places(errorWith("x", `TypeError: x\n    at ${SCRIPT}:3:4\n    at async t (${SCRIPT}?dpl=1:5:6)`)), [
      [3, 4],
      [5, 6]
    ]);
    assert.deepEqual(places(errorWith("x", `t@${SCRIPT}:3:4\n@${SCRIPT}:5:6\n[native code]\n`)), [
      [3, 4],
      [5, 6]
    ]);

    const fake = `x\n    at t (${SCRIPT}:7:7)\nt@${SCRIPT}:7:7`;
    assert.deepEqual(places(errorWith(fake, `TypeError: ${fake}`)), []);
    assert.deepEqual(places(errorWith(fake, `TypeError: ${fake}\n    at t (${SCRIPT}:3:4)`)), [[3, 4]]);
    // The message was changed after the stack was made, so nobody knows where the old one ends.
    assert.deepEqual(places(errorWith("other", `TypeError: ${fake}\n    at t (${SCRIPT}:3:4)`)), []);
  });

  test("a message leaves the page only from the list; React's numbered errors keep their number", () => {
    const [react] = describeBrowserError(
      errorWith(`Minified React error #418; visit https://react.dev/errors/418?args[]=${VALUE}`, "", Error),
      ORIGIN
    );
    assert.deepEqual([react.code, react.message], ["react-418", null]);

    assert.equal(describeBrowserError(new TypeError("Failed to fetch"), ORIGIN)[0].message, "Failed to fetch");

    const [, cause] = describeBrowserError(
      new Error(VALUE, { cause: new Error("Minified React error #31; visit") }),
      ORIGIN
    );
    assert.equal(cause.code, "react-31");
    assert.ok(!JSON.stringify(describeBrowserError(new Error(VALUE, { cause: VALUE }), ORIGIN)).includes(VALUE));
  });
});
