/**
 * Made-up currency codes for tests. The exchange-rate provider's cache (`ExchangeRate`) is shared by
 * every workspace, so a test that needs "no rate" or "exactly this rate" needs a code no other test
 * has: never draw one at random, take it from here (#821).
 */
import { prisma } from "./ownerPrisma";

const LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";

/** No code the tests write out (PLN, EUR, USD, XTS and the like) starts with one of these. */
const FIRST_LETTERS = "FIKLMOQTVWYZ";

const CODES = FIRST_LETTERS.length * LETTERS.length * LETTERS.length;

/**
 * A code nobody else gets: the counter lives in the test database, so it holds across test files
 * running in parallel and across runs on the same database. Once it has gone all the way round, a
 * code that still has a cached rate is passed over.
 */
export async function uniqueCurrency(): Promise<string> {
  for (;;) {
    const number = await nextNumber();
    const code =
      FIRST_LETTERS[Math.floor(number / (LETTERS.length * LETTERS.length)) % FIRST_LETTERS.length]! +
      LETTERS[Math.floor(number / LETTERS.length) % LETTERS.length]! +
      LETTERS[number % LETTERS.length]!;
    if (!(await prisma.exchangeRate.findFirst({ where: { baseCurrency: code }, select: { id: true } }))) return code;
  }
}

async function nextNumber(): Promise<number> {
  const [, , rows] = await prisma.$transaction([
    // Two files creating the sequence at once would fail; the lock lets one go first.
    prisma.$executeRaw`SELECT pg_advisory_xact_lock(821)`,
    prisma.$executeRawUnsafe(`CREATE SEQUENCE IF NOT EXISTS test_currency_code MINVALUE 0 MAXVALUE ${CODES - 1} CYCLE`),
    prisma.$queryRaw<Array<{ number: number }>>`SELECT nextval('test_currency_code')::int AS number`
  ]);
  return rows[0]!.number;
}
