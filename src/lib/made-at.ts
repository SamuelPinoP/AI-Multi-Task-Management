// When something was made, by the clock of the device that made it. The Android app's sync and the recordings on notes go
// by the same rule, and this file has no Node or browser-only APIs, so anything can use it.

/** A time as the API writes them (ISO 8601 in UTC), or null. */
export function parseInstant(value: unknown): Date | null {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}:\d{2})$/.test(value)) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** The device's time for it, unless there's none or it's in the future or before AI Multi existed: then it's now. */
export function madeAt(sent: unknown, now: Date): Date {
  const time = parseInstant(sent);
  return time && time.getTime() <= now.getTime() && time.getUTCFullYear() >= 2000 ? time : now;
}
