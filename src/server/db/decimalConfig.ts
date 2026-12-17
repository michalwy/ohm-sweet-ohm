import { Prisma } from "@/generated/prisma/client";

/**
 * How the application calculates with decimals (#495). Prisma's `Decimal` (decimal.js) keeps 20
 * significant digits by default and writes small and large values in exponent notation. A stored
 * quantity, price or amount has up to 65 digits (`DECIMAL(65,30)`), so with 20 digits a sum or a
 * difference of stored values could come out wrong, and an answer could print `1e-7`, which the
 * application itself does not read back as a number (#456).
 *
 * Every `Decimal` the application makes or reads from the database is this one class, so this
 * setting covers them all: 100 significant digits (more than a sum of stored values needs), and
 * `toString` always in plain notation.
 */
Prisma.Decimal.set({ precision: 100, toExpNeg: -9e15, toExpPos: 9e15 });
