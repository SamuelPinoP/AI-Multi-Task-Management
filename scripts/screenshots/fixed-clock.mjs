/**
 * The README screenshots' server clock (#295): `npm run screenshots` preloads this module into the
 * server with `--import`, and from then on it's always DEMO_NOW there, however long the run takes.
 * The browser gets the same instant from Playwright's `page.clock`, so the same code always shows
 * the same day and time ("4 min left" on Home is worked out on the server).
 *
 * Only "now" changes: `new Date()`, `Date()` and `Date.now()`. A date built from a value, `Date.parse`
 * and `Date.UTC` are untouched, and every date is still an `instanceof Date`. Timers still run, and
 * no code the pages use waits for `Date.now()` to move.
 */
import { DEMO_NOW } from "./screenshots-core.mjs";

const RealDate = globalThis.Date;
const now = () => RealDate.parse(DEMO_NOW);

function FixedDate(...args) {
  if (!new.target) return new RealDate(now()).toString();
  return Reflect.construct(RealDate, args.length > 0 ? args : [now()], new.target);
}
// The same prototype, so every date is alike and `instanceof Date` holds for all of them.
FixedDate.prototype = RealDate.prototype;
Object.defineProperties(FixedDate, {
  now: { value: now, writable: true, configurable: true },
  parse: { value: RealDate.parse, writable: true, configurable: true },
  UTC: { value: RealDate.UTC, writable: true, configurable: true },
});
globalThis.Date = FixedDate;
