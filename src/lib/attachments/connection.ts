// Whether this is a phone on its data plan (#743): videos wait for Wi-Fi there, or until someone opens one.

type Connection = { type?: string; saveData?: boolean };

/** Only Chrome on Android says what it's connected with. */
export function currentConnection(): Connection | undefined {
  return typeof navigator === "undefined" ? undefined : (navigator as Navigator & { connection?: Connection }).connection;
}

/** A phone that doesn't say it's on Wi-Fi, as an iPhone never does, counts as not: a video can use up a data plan. */
export function mayGetVideos(userAgent: string, connection: Connection | undefined) {
  if (!/iPhone|iPod|Android.*Mobile/i.test(userAgent)) return true;
  return !connection?.saveData && (connection?.type === "wifi" || connection?.type === "ethernet");
}

export function videosMayComeNow() {
  return typeof navigator === "undefined" || mayGetVideos(navigator.userAgent, currentConnection());
}
