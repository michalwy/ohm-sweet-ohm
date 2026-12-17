/**
 * Unit prices, unit costs and average costs keep 4 decimal places and are shown with as many as they
 * need between 2 and 4: 0.50, 0.125, 0.0042. Totals (lines, orders, stock value) keep and show 2
 * (the owner, 2026-12-16, audit question Q17, #414).
 */
export const UNIT_AMOUNT_DECIMALS = 4;

/**
 * A unit amount for display: rounded to 4 decimals, then trailing zeros dropped down to 2. Takes a
 * number or a decimal string (as the server sends); anything that is not a number comes back as is.
 */
export function formatUnitAmount(value: number | string): string {
  const number = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(number)) return String(value);
  return trimUnitAmount(number.toFixed(UNIT_AMOUNT_DECIMALS));
}

/** `1.2500` → `1.25`, `0.0040` → `0.004`, `3.0000` → `3.00`: drops zeros past the 2nd decimal. */
export function trimUnitAmount(fixed: string): string {
  const match = /^(-?\d+\.\d{2}\d*?)0*$/.exec(fixed);
  return match ? match[1]! : fixed;
}
