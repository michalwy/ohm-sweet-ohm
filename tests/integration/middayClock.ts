/**
 * Import this in a test file that asks the app for "today" more than once: this process's clock then
 * starts at noon UTC of the current day and runs on, so no day ends while the file runs. Only `Date`
 * is moved: timers and the database keep their own time.
 */
const RealDate = Date;
const DAY_MS = 24 * 60 * 60 * 1000;
const startedAt = RealDate.now();
const offset = Math.floor(startedAt / DAY_MS) * DAY_MS + DAY_MS / 2 - startedAt;
const now = () => RealDate.now() + offset;

globalThis.Date = new Proxy(RealDate, {
  construct: (target, args, newTarget) => Reflect.construct(target, args.length > 0 ? args : [now()], newTarget) as Date,
  get: (target, key, receiver) => (key === "now" ? now : (Reflect.get(target, key, receiver) as unknown))
});

export {};
