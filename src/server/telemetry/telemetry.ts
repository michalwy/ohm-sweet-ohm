import { randomUUID } from "node:crypto";

import { getAppVersion } from "@/lib/version";
import { describeError, type DescribedError } from "@/server/telemetry/errorReport";
import { placesInSource } from "@/server/telemetry/errorPlaces";
import { getRequestOrigin } from "@/server/telemetry/requestOrigin";
import { OTHER_ROUTE, pageRouteOf } from "@/lib/pageRoutes";
import { readTelemetrySettings, type TelemetrySettings } from "@/server/telemetry/telemetrySettings";

/**
 * Reporting unexpected errors, and sending counted use, to the address this installation configures (#657,
 * #659, ADR 0054). Off by default, and then nothing here does anything.
 *
 * `reportError` is called where an unexpected error is logged. **It never delays or breaks what calls it**:
 * it returns at once and never throws, a report is given five seconds, and one that cannot be sent is
 * lost. The log says so once in the life of the process.
 *
 * The format is the one PostHog takes: a batch of events, an error as `$exception`.
 */

/** Which part of OhmSweetOhm the process is. */
export type TelemetryService = "app" | "worker";

/** Where an event is from. A browser's errors are passed on by the app, and say so. */
type Source = TelemetryService | "browser";

const SEND_TIMEOUT_MS = 5_000;
/** An error that repeats must not turn into a flood: what is above these is lost. Use has room of its own. */
const LIMITS = {
  error: { atOnce: 10, aMinute: 60 },
  use: { atOnce: 50, aMinute: 1_000 }
};

type Kind = keyof typeof LIMITS;

type State = {
  service: TelemetryService;
  /** What the log has said already. */
  said: Set<string>;
  /** Errors reported already: one can pass several places that report. */
  reported: WeakSet<object>;
  sending: Record<Kind, Set<Promise<void>>>;
  minute: Record<Kind, { startedAt: number; count: number }>;
};

/** On `globalThis`: a production build loads this module more than once (`db/prisma.ts`). */
const shared = globalThis as unknown as { osoTelemetry?: State };
const state: State = (shared.osoTelemetry ??= {
  service: "app",
  said: new Set(),
  reported: new WeakSet(),
  sending: { error: new Set(), use: new Set() },
  minute: { error: { startedAt: 0, count: 0 }, use: { startedAt: 0, count: 0 } }
});

/**
 * Called once as a process starts: says which part it is, says in the log whether it reports or that a
 * setting is wrong, and has the errors reported that nothing caught.
 */
export function startTelemetry(service: TelemetryService): void {
  state.service = service;

  const settings = currentSettings();

  if (!settings) {
    return;
  }

  console.log(
    JSON.stringify({
      event: "telemetry-on",
      reports: settings.key === null ? "errors" : "errors and counted use",
      service,
      unit: settings.unit
    })
  );

  if (service === "app") {
    // Next.js listens to both already, logs them and goes on.
    process.on("uncaughtException", (error) => reportError(error));
    process.on("unhandledRejection", (error) => reportError(error));
  } else {
    // Without a listener the worker would end at once, and the report with it. It ends all the same.
    process.on("uncaughtException", (error) => {
      console.error(error);
      reportError(error);
      void flushTelemetry(2_000).finally(() => process.exit(1));
    });
  }
}

/** The settings when this process reports; null when it does not, for whatever reason. */
function currentSettings(): TelemetrySettings | null {
  const { settings, problem } = readTelemetrySettings();

  if (problem) {
    sayOnce("setting-ignored", { ...problem, effect: "Nothing is reported." });
  }

  return settings;
}

/**
 * Reports an unexpected error, if this installation reports errors. Call it where the error is logged,
 * with the route as a pattern where the caller knows it.
 */
export function reportError(error: unknown, place: { route?: string } = {}): void {
  try {
    const settings = currentSettings();

    if (!settings || wasReported(error)) {
      return;
    }

    const described = describeError(error, process.cwd());
    // Asked for now, while the request it was in is still the current one.
    const route = place.route ?? getRequestOrigin()?.route() ?? currentPageRoute();

    send(settings, "error", async () => {
      for (const one of described) {
        one.places = await placesInSource(one.places, process.cwd());
      }

      return errorEvent(settings, described, await route);
    });
  } catch {
    sayOnce("telemetry-not-sent", { reason: "The report could not be made." });
  }
}

/** Whether this installation takes the errors of its people's browsers, to report them (#658). */
export function reportsBrowserErrors(): boolean {
  return currentSettings() !== null;
}

/** Reports an error of somebody's browser, already held to the form: `browserErrors.ts` does that. */
export function reportBrowserError(described: DescribedError[], route: string): void {
  const settings = currentSettings();

  if (settings) {
    send(settings, "error", async () => errorEvent(settings, described, route, "browser"));
  }
}

function wasReported(error: unknown): boolean {
  if (typeof error !== "object" || error === null) {
    return false;
  }

  if (state.reported.has(error)) {
    return true;
  }

  state.reported.add(error);
  return false;
}

/** The page a server action was called from, as a pattern. Other requests say their route themselves. */
async function currentPageRoute(): Promise<string> {
  if (state.service !== "app") {
    return OTHER_ROUTE;
  }

  try {
    const { headers } = await import("next/headers");
    const requestHeaders = await headers();
    const page = requestHeaders.has("next-action") ? URL.parse(requestHeaders.get("referer") ?? "") : null;

    return page ? pageRouteOf(page.pathname) : OTHER_ROUTE;
  } catch {
    // Not in a request.
    return OTHER_ROUTE;
  }
}

export type CountingSettings = TelemetrySettings & { key: string };

/** The settings when this installation counts use (#659); null when it does not. */
export function countingSettings(): CountingSettings | null {
  const settings = currentSettings();

  return settings && settings.key !== null ? { ...settings, key: settings.key } : null;
}

/** What a counted event says of itself; `usage.ts` makes it. */
export type UseEvent = {
  event: string;
  /** The workspace's pseudonym, or null for an event that belongs to none. */
  workspace: string | null;
  uuid: string;
  properties: Record<string, string>;
};

/** Sends a counted event in the background. `makeEvent` may answer null: then nothing is sent. */
export function sendUse(settings: CountingSettings, makeEvent: () => Promise<UseEvent | null>): void {
  const timestamp = new Date().toISOString();

  send(settings, "use", async () => {
    const use = await makeEvent();

    return (
      use && {
        event: use.event,
        distinct_id: use.workspace ?? settings.unit,
        uuid: use.uuid,
        timestamp,
        properties: { ...use.properties, ...commonProperties(settings, state.service) }
      }
    );
  });
}

type TelemetryEvent = {
  event: string;
  distinct_id: string;
  uuid: string;
  timestamp: string;
  properties: Record<string, unknown>;
};

/** What every event says of where it is from. Nobody has a profile, and no address or place is taken. */
function commonProperties(settings: TelemetrySettings, service: Source) {
  return {
    unit: settings.unit,
    release: getAppVersion(),
    service,
    $process_person_profile: false,
    $geoip_disable: true,
    $ip: null
  };
}

function errorEvent(
  settings: TelemetrySettings,
  described: DescribedError[],
  route: string,
  service: Source = state.service
): TelemetryEvent {
  return {
    event: "$exception",
    // The format asks for a sender; it is the installation, never a person.
    distinct_id: settings.unit,
    uuid: randomUUID(),
    timestamp: new Date().toISOString(),
    properties: {
      ...commonProperties(settings, service),
      route,
      error_code: described[0]?.code ?? null,
      $exception_level: "error",
      $exception_list: described.map((one, index) => ({
        type: one.type,
        value: [one.code, one.message ?? "(message left out)"].filter(Boolean).join(": "),
        mechanism: { type: index === 0 ? "generic" : "chained", handled: true, synthetic: false },
        ...(one.places.length > 0
          ? {
              stacktrace: {
                type: "raw",
                // The format has the innermost call last.
                frames: [...one.places].reverse().map((place) => ({
                  platform: service === "browser" ? "web:javascript" : "node:javascript",
                  filename: place.file,
                  function: place.function ?? "?",
                  lineno: place.line,
                  colno: place.column,
                  in_app: true
                }))
              }
            }
          : {})
      }))
    }
  };
}

/** Sends one event in the background, or nothing when there is none after all. */
function send(settings: TelemetrySettings, kind: Kind, makeEvent: () => Promise<TelemetryEvent | null>): void {
  if (!mayMakeOneMore(kind)) {
    sayOnce("telemetry-not-sent", { reason: "Too many at once; some are left out." });
    return;
  }

  const sending = (async () => {
    let event: TelemetryEvent | null;

    try {
      event = await makeEvent();
    } catch {
      sayOnce("telemetry-not-sent", { reason: "An event could not be made." });
      return;
    }

    if (!event) {
      return;
    }

    try {
      const response = await fetch(`${settings.url}/batch/`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          api_key: settings.token,
          batch: [event],
          sent_at: new Date().toISOString()
        }),
        cache: "no-store",
        // Only the configured address gets it, not one it points to.
        redirect: "error",
        signal: AbortSignal.timeout(SEND_TIMEOUT_MS)
      });

      await response.body?.cancel();

      if (!response.ok) {
        sayOnce("telemetry-not-sent", { reason: `The address answered ${response.status}.` });
      }
    } catch (error) {
      sayOnce("telemetry-not-sent", {
        reason:
          error instanceof Error && error.name === "TimeoutError"
            ? "The address did not answer in time."
            : "The address could not be reached."
      });
    }
  })();

  state.sending[kind].add(sending);
  void sending.finally(() => state.sending[kind].delete(sending));
}

function mayMakeOneMore(kind: Kind): boolean {
  const now = Date.now();
  const { atOnce, aMinute } = LIMITS[kind];

  if (now - state.minute[kind].startedAt >= 60_000) {
    state.minute[kind] = { startedAt: now, count: 0 };
  }

  if (state.sending[kind].size >= atOnce || state.minute[kind].count >= aMinute) {
    return false;
  }

  state.minute[kind].count += 1;
  return true;
}

/** Waits for what is being sent, at most `timeoutMs`: for a process that is about to end. */
export async function flushTelemetry(timeoutMs: number): Promise<void> {
  let timer: NodeJS.Timeout | undefined;

  await Promise.race([
    Promise.all([...state.sending.error, ...state.sending.use]),
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, timeoutMs);
    })
  ]);
  clearTimeout(timer);
}

/** One line in the log for each kind of event, however often it happens. */
function sayOnce(event: string, facts: Record<string, string>): void {
  if (!state.said.has(event)) {
    state.said.add(event);
    console.warn(JSON.stringify({ event, ...facts }));
  }
}
