import "server-only";

import { AsyncLocalStorage } from "node:async_hooks";

import { Prisma } from "@/generated/prisma/client";
import { prisma, workspaceDb } from "@/server/db/prisma";
import { parseDecimalInput } from "@/server/numbers";
import { reportError } from "@/server/telemetry/telemetry";

/**
 * Exchange rates (#411, the owner's decision Q10, ADR 0015).
 *
 * A rate converts 1 unit of `from` into `to` on a day. For a workspace it is, in this order:
 *
 * 1. the workspace's own manual rate for that day (`WorkspaceExchangeRate`), set by a member and
 *    applying to that workspace only;
 * 2. the rate provider's rate for that day, cached for every workspace (`ExchangeRate`);
 * 3. fetched from the provider — the European Central Bank's reference rates through Frankfurter
 *    (`api.frankfurter.dev/v2`) — with a time limit, and cached.
 *
 * The provider answers a day it has not published yet (a weekend, a holiday, today before the
 * afternoon release) with its latest earlier figure. That figure is kept under its own day, and
 * under the day asked for only when that day is over, so a day never keeps an earlier day's rate
 * once its own is published. Fetching happens outside database transactions: callers look rates up
 * first and pass them in.
 *
 * Days are calendar days, `YYYY-MM-DD`. "Today" is the caller's calendar day (`calendarDay` with
 * their time zone), not the UTC date.
 */

export type ExchangeRateSourceValue = "PROVIDER" | "MANUAL";

/** A rate and where it came from: `date` is the day the figure is for (the provider's own date). */
export type ResolvedExchangeRate = {
  rate: Prisma.Decimal;
  source: ExchangeRateSourceValue;
  date: string;
};

const PROVIDER_URL = "https://api.frankfurter.dev/v2/rate";
const DEFAULT_PROVIDER_TIMEOUT_MS = 5_000;

function providerTimeoutMs() {
  const configured = Number(process.env.OSO_EXCHANGE_RATE_TIMEOUT_MS);
  return Number.isFinite(configured) && configured > 0 ? configured : DEFAULT_PROVIDER_TIMEOUT_MS;
}

/** The calendar day of `date` in `timeZone` (an IANA name; UTC when left out or unknown). */
export function calendarDay(date: Date, timeZone?: string | null): string {
  if (timeZone) {
    try {
      return new Intl.DateTimeFormat("en-CA", {
        timeZone,
        year: "numeric",
        month: "2-digit",
        day: "2-digit"
      }).format(date);
    } catch {
      // An unknown time zone falls back to UTC.
    }
  }
  return date.toISOString().slice(0, 10);
}

/** A real calendar day written `YYYY-MM-DD` (`invalid-date` otherwise). */
export function assertDay(day: string) {
  // A thirteenth month makes no date at all, a thirtieth of February one of March.
  const date = /^\d{4}-\d{2}-\d{2}$/.test(day) ? dayToDate(day) : null;
  if (!date || Number.isNaN(date.getTime()) || dateToDay(date) !== day) {
    throw new Error("invalid-date");
  }
}

/** A `YYYY-MM-DD` day as the `@db.Date` value Prisma stores for it. */
export function dayToDate(day: string): Date {
  return new Date(`${day}T00:00:00.000Z`);
}

function dateToDay(date: Date): string {
  return date.toISOString().slice(0, 10);
}

export class ExchangeRateUnavailableError extends Error {
  readonly from: string;
  readonly to: string;
  readonly date: string;
  constructor(from: string, to: string, date: string) {
    super("exchange-rate-unavailable");
    this.from = from;
    this.to = to;
    this.date = date;
  }

  /** Passed on by the API (#282), so a caller can save a manual rate for exactly this pair and day. */
  get details(): Record<string, string> {
    return { from: this.from, to: this.to, date: this.date };
  }
}

const ONE: ResolvedExchangeRate["rate"] = new Prisma.Decimal(1);

/**
 * The stored rate for a workspace, pair and day — its manual rate, else the provider's cached one —
 * without asking the provider. Null when neither is stored.
 */
export async function findStoredExchangeRate(
  workspaceId: string,
  from: string,
  to: string,
  day: string
): Promise<ResolvedExchangeRate | null> {
  if (from === to) return { rate: ONE, source: "PROVIDER", date: day };

  const date = dayToDate(day);
  const manual = await workspaceDb(workspaceId).workspaceExchangeRate.findUnique({
    where: {
      workspaceId_baseCurrency_quoteCurrency_date: { workspaceId, baseCurrency: from, quoteCurrency: to, date }
    },
    select: { rate: true }
  });
  if (manual) return { rate: manual.rate, source: "MANUAL", date: day };

  const cached = await prisma.exchangeRate.findUnique({
    where: { baseCurrency_quoteCurrency_date: { baseCurrency: from, quoteCurrency: to, date } },
    select: { rate: true, providerDate: true }
  });
  if (cached) {
    return { rate: cached.rate, source: "PROVIDER", date: cached.providerDate ? dateToDay(cached.providerDate) : day };
  }
  return null;
}

/**
 * The latest stored rate on or before `day` — a manual rate of the workspace or a provider rate,
 * whichever is for the later day (the manual one on a tie) — without asking the provider. What an
 * order shows as its estimated rate (#411).
 */
export async function findLatestStoredExchangeRate(
  workspaceId: string,
  from: string,
  to: string,
  day: string
): Promise<ResolvedExchangeRate | null> {
  if (from === to) return { rate: ONE, source: "PROVIDER", date: day };

  const date = dayToDate(day);
  const [manual, cached] = await Promise.all([
    workspaceDb(workspaceId).workspaceExchangeRate.findFirst({
      where: { workspaceId, baseCurrency: from, quoteCurrency: to, date: { lte: date } },
      orderBy: { date: "desc" },
      select: { rate: true, date: true }
    }),
    prisma.exchangeRate.findFirst({
      where: { baseCurrency: from, quoteCurrency: to, date: { lte: date } },
      orderBy: { date: "desc" },
      select: { rate: true, date: true, providerDate: true }
    })
  ]);

  const providerDay = cached ? dateToDay(cached.providerDate ?? cached.date) : null;
  if (manual && (!providerDay || dateToDay(manual.date) >= providerDay)) {
    return { rate: manual.rate, source: "MANUAL", date: dateToDay(manual.date) };
  }
  return cached && providerDay ? { rate: cached.rate, source: "PROVIDER", date: providerDay } : null;
}

/**
 * The rate for a workspace, pair and day: stored, else fetched from the provider (and cached).
 * Null when none can be had — the provider did not answer in time, or has no such rate. Never call
 * it inside a database transaction.
 */
export async function resolveExchangeRate(
  workspaceId: string,
  from: string,
  to: string,
  day: string
): Promise<ResolvedExchangeRate | null> {
  const supplied = findSuppliedExchangeRate(from, to, day);
  if (supplied) return supplied;

  const stored = await findStoredExchangeRate(workspaceId, from, to, day);
  if (stored) return stored;

  const fetched = await fetchProviderRate(from, to, day);
  if (!fetched) return null;

  const rate = new Prisma.Decimal(fetched.rate);
  const providerDate = dayToDate(fetched.date);
  const cache = (cacheDay: string) =>
    prisma.exchangeRate.upsert({
      where: {
        baseCurrency_quoteCurrency_date: { baseCurrency: from, quoteCurrency: to, date: dayToDate(cacheDay) }
      },
      create: { baseCurrency: from, quoteCurrency: to, date: dayToDate(cacheDay), rate, providerDate },
      update: { rate, providerDate, fetchedAt: new Date() }
    });

  // The figure is kept under its own day, which is published; under the day asked for only when it
  // is that day's own figure or that day is over (the provider will not publish one for it later).
  await cache(fetched.date);
  if (fetched.date !== day && day < calendarDay(new Date())) {
    await cache(day);
  }

  return { rate, source: "PROVIDER", date: fetched.date };
}

/**
 * A rate the user typed for one call (#357): over MCP, a call that fails with
 * `exchange-rate-unavailable` asks the user for the rate and runs again with it. The rate is used
 * for that call only, as the workspace's manual rate would be (source MANUAL), and stored nowhere
 * but where the call itself records the rate it used (a receipt's rate, an order's converted
 * amounts); it never becomes a `WorkspaceExchangeRate`.
 */
export type SuppliedExchangeRate = { from: string; to: string; date: string; rate: string };

const suppliedExchangeRates = new AsyncLocalStorage<readonly SuppliedExchangeRate[]>();

/** Runs `work` with `rates` taking precedence in `resolveExchangeRate` for their pairs and days. */
export function withSuppliedExchangeRates<T>(
  rates: readonly SuppliedExchangeRate[],
  work: () => Promise<T>
): Promise<T> {
  return rates.length === 0 ? work() : suppliedExchangeRates.run(rates, work);
}

function findSuppliedExchangeRate(from: string, to: string, day: string): ResolvedExchangeRate | null {
  const supplied = suppliedExchangeRates
    .getStore()
    ?.find((rate) => rate.from === from && rate.to === to && rate.date === day);

  return supplied ? { rate: new Prisma.Decimal(supplied.rate), source: "MANUAL", date: day } : null;
}

/**
 * The pairs this server has asked the provider about while a list was read, and for which day
 * (#500). Kept in memory: one entry per pair, so it stays small, and a restart only means one more
 * request.
 */
const providerAskedForReading = new Map<string, string>();

/**
 * The rate for showing an estimate (a shopping list read, #500): stored, else fetched from the
 * provider at most once a day per pair, whether the provider answered, failed or had no rate. A
 * later read the same day that finds nothing stored answers null at once instead of waiting for the
 * provider again. Orders and receipts use `resolveExchangeRate`, which always asks.
 */
export async function resolveExchangeRateForReading(
  workspaceId: string,
  from: string,
  to: string,
  day: string
): Promise<ResolvedExchangeRate | null> {
  const stored = await findStoredExchangeRate(workspaceId, from, to, day);
  if (stored) return stored;

  const pair = `${from}>${to}`;
  if (providerAskedForReading.get(pair) === day) return null;
  // Marked before asking, so reads at the same moment do not ask as well.
  providerAskedForReading.set(pair, day);

  return resolveExchangeRate(workspaceId, from, to, day);
}

/** An estimate asks for a newer rate when the stored one is older than this (#751, the owner, 2026-12-30). */
const ESTIMATE_RATE_MAX_AGE_DAYS = 7;

/** Whether a rate of `rateDay` is too old to estimate with on `day` without asking for a newer one. */
export function isOldForEstimate(rateDay: string, day: string): boolean {
  const ageDays = (dayToDate(day).getTime() - dayToDate(rateDay).getTime()) / (24 * 60 * 60 * 1000);
  return ageDays > ESTIMATE_RATE_MAX_AGE_DAYS;
}

/**
 * The rate a shopping list's estimate is worked out at (#751): the latest stored one, manual or the
 * provider's, while it is at most 7 days old; past that the provider is asked, within the daily
 * limit of `resolveExchangeRateForReading`, and the figure for the later day is used. So an old rate
 * comes back only when there is no newer one: its `date` says how old it is (`isOldForEstimate`).
 * Null when there is none at all. Never call it inside a database transaction.
 */
export async function resolveExchangeRateForEstimate(
  workspaceId: string,
  from: string,
  to: string,
  day: string
): Promise<ResolvedExchangeRate | null> {
  const stored = await findLatestStoredExchangeRate(workspaceId, from, to, day);
  if (stored && !isOldForEstimate(stored.date, day)) return stored;

  const asked = await resolveExchangeRateForReading(workspaceId, from, to, day);
  // The provider's last figure can be older than the stored rate: a currency it no longer quotes.
  return asked && (!stored || asked.date > stored.date) ? asked : stored;
}

/** As `resolveExchangeRate`, but failing with `exchange-rate-unavailable` instead of null. */
export async function resolveExchangeRateOrThrow(
  workspaceId: string,
  from: string,
  to: string,
  day: string
): Promise<ResolvedExchangeRate> {
  const resolved = await resolveExchangeRate(workspaceId, from, to, day);
  if (!resolved) throw new ExchangeRateUnavailableError(from, to, day);
  return resolved;
}

/**
 * One rate from the provider, with the day its figure is for, or null. Bounded by a time limit
 * (`OSO_EXCHANGE_RATE_TIMEOUT_MS`, 5 s by default), so a slow provider cannot hold up a request.
 */
async function fetchProviderRate(from: string, to: string, day: string): Promise<{ rate: number; date: string } | null> {
  const url = `${PROVIDER_URL}/${from.toLowerCase()}/${to.toLowerCase()}?date=${day}&providers=ecb`;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(providerTimeoutMs()) });
    if (!res.ok) {
      console.error(`[exchangeRates] The rate provider answered ${res.status} for ${from}→${to} on ${day}`);
      return null;
    }
    const body = (await res.json()) as { date?: unknown; rate?: unknown };
    if (typeof body.rate !== "number" || !(body.rate > 0) || typeof body.date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(body.date)) {
      console.error(`[exchangeRates] No usable rate in the provider's answer for ${from}→${to} on ${day}`);
      return null;
    }
    // A figure for a later day than asked would not be that day's rate.
    if (body.date > day) return null;
    return { rate: body.rate, date: body.date };
  } catch (err) {
    console.error(`[exchangeRates] Fetching ${from}→${to} on ${day} failed:`, err);
    reportError(err);
    return null;
  }
}

/**
 * Saves a workspace's manual rate for a pair and day, replacing its earlier one for that day. It
 * applies to that workspace only and records who set it (#411, the owner's decision Q10).
 */
export async function saveManualExchangeRate(input: {
  workspaceId: string;
  userId: string;
  from: string;
  to: string;
  day: string;
  rate: string;
}): Promise<Prisma.Decimal> {
  assertDay(input.day);
  const decimal = parsePositiveRate(input.rate);
  const date = dayToDate(input.day);
  await workspaceDb(input.workspaceId).workspaceExchangeRate.upsert({
    where: {
      workspaceId_baseCurrency_quoteCurrency_date: {
        workspaceId: input.workspaceId,
        baseCurrency: input.from,
        quoteCurrency: input.to,
        date
      }
    },
    create: {
      workspaceId: input.workspaceId,
      baseCurrency: input.from,
      quoteCurrency: input.to,
      date,
      rate: decimal,
      setByUserId: input.userId
    },
    update: { rate: decimal, setByUserId: input.userId }
  });
  return decimal;
}

/** A rate typed by hand: a plain decimal above 0 (#456; `invalid-exchange-rate` otherwise). */
export function parsePositiveRate(raw: string): Prisma.Decimal {
  const decimal = parseDecimalInput(raw, "invalid-exchange-rate");
  if (decimal.lessThanOrEqualTo(0)) throw new Error("invalid-exchange-rate");
  return decimal;
}
