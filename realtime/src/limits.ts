// The Worker's limits, apart from index.ts: the runtime reads every export of the main module as an entry
// point, and refuses to start on anything else, such as a number.

/** A person's sockets past this many close, oldest first. A browser's tabs share one, so this is a lot of devices. */
export const MAX_SOCKETS = 20;
/** The biggest notify call read, in bytes: 200 IDs and a hint fit in about 6,000. */
export const MAX_NOTIFY_BYTES = 16_384;
/**
 * The most signals (#743) one socket sends in a minute, or it's closed: opening a file on another device takes two. A
 * page stuck in a loop then meets the back-off of its reconnects instead of using up everyone's requests for the day.
 */
export const MAX_SIGNALS_PER_MINUTE = 120;
