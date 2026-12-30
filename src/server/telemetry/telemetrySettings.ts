/**
 * Whether this installation reports its unexpected errors and counts use, and where to (#657, #659, ADR
 * 0054): settings of the installation's configuration, off by default.
 *
 * **There is no default address, and none may ever stand here**: an installation sends only where the person
 * who runs it says. `tests/unit/telemetryOff.test.ts` holds that.
 *
 * A wrong setting never stops the app: reporting stays off and the log says so once (`telemetry.ts`).
 * Pure, so unit tests can load it.
 */

/** `off` (the default), `errors`, or `all`: errors and counted use. */
export const TELEMETRY_SETTING = "OSO_TELEMETRY";
/** The address of the error tracker, without a path to an endpoint. */
export const TELEMETRY_URL_SETTING = "OSO_TELEMETRY_URL";
/** The project's token there. */
export const TELEMETRY_TOKEN_SETTING = "OSO_TELEMETRY_TOKEN";
/** A name for this installation, which stands on everything it sends. */
export const TELEMETRY_UNIT_SETTING = "OSO_TELEMETRY_UNIT";

/** The secret key that turns a workspace into a pseudonym; asked for only with `all`. */
export const TELEMETRY_KEY_SETTING = "OSO_TELEMETRY_KEY";

const MIN_KEY_LENGTH = 32;

/** The name of an installation that was given none. */
export const UNNAMED_UNIT = "unnamed";

export type TelemetrySettings = {
  /** Without a trailing slash. */
  url: string;
  token: string;
  unit: string;
  /** The key for pseudonyms where use is counted; null where only errors are reported. */
  key: string | null;
};

export type TelemetryReading = {
  /** Null: nothing is sent. */
  settings: TelemetrySettings | null;
  /** Why nothing is sent although a setting asks for it. Names the setting, never its value. */
  problem: { setting: string; reason: string } | null;
};

const OFF: TelemetryReading = { settings: null, problem: null };

export function readTelemetrySettings(env: Readonly<Record<string, string | undefined>> = process.env): TelemetryReading {
  const value = (setting: string) => env[setting]?.trim() ?? "";
  const wrong = (setting: string, reason: string): TelemetryReading => ({ settings: null, problem: { setting, reason } });
  const mode = value(TELEMETRY_SETTING);

  if (mode === "" || mode === "off") {
    return OFF;
  }

  if (mode !== "errors" && mode !== "all") {
    return wrong(TELEMETRY_SETTING, "It must be off, errors or all.");
  }

  const url = readAddress(value(TELEMETRY_URL_SETTING));

  if (!url) {
    return wrong(
      TELEMETRY_URL_SETTING,
      "It must be the http or https address of your error tracker, without user name, query or fragment. There is no default."
    );
  }

  const token = value(TELEMETRY_TOKEN_SETTING);

  if (!/^[\x21-\x7e]+$/.test(token)) {
    return wrong(TELEMETRY_TOKEN_SETTING, "It must be the project's token at your error tracker.");
  }

  const unit = value(TELEMETRY_UNIT_SETTING) || UNNAMED_UNIT;

  if (!/^[A-Za-z0-9_-]{1,60}$/.test(unit)) {
    return wrong(TELEMETRY_UNIT_SETTING, "It may have letters, digits, _ and -, at most 60 characters.");
  }

  const key = mode === "all" ? value(TELEMETRY_KEY_SETTING) : null;

  if (key !== null && key.length < MIN_KEY_LENGTH) {
    return wrong(TELEMETRY_KEY_SETTING, `With all, it must be a secret of at least ${MIN_KEY_LENGTH} characters.`);
  }

  return { settings: { url, token, unit, key }, problem: null };
}

function readAddress(text: string): string | null {
  const url = URL.parse(text);

  if (!url || !/^https?:$/.test(url.protocol) || url.username || url.password || url.search || url.hash) {
    return null;
  }

  return `${url.origin}${url.pathname}`.replace(/\/+$/, "");
}
