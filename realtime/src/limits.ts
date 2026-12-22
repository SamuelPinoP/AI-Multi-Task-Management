// The Worker's limits, apart from index.ts: the runtime reads every export of the main module as an entry
// point, and refuses to start on anything else, such as a number.

/** A person's sockets past this many close, oldest first. A browser's tabs share one, so this is a lot of devices. */
export const MAX_SOCKETS = 20;
/** The biggest notify call read, in bytes: 200 IDs and a hint fit in about 6,000. */
export const MAX_NOTIFY_BYTES = 16_384;
