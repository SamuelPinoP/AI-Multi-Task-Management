// Whether this is a phone on its data plan (#743): videos wait for Wi-Fi there, or until someone opens one.

type Connection = { type?: string; saveData?: boolean };

/** Only Chrome on Android says what it's connected with. */
export function currentConnection(): Connection | undefined {
  return typeof navigator === "undefined" ? undefined : (navigator as Navigator & { connection?: Connection }).connection;
}

/** Calls back when that changes, where the browser says so, until what it gives back is called. */
export function onConnectionChange(changed: () => void) {
  const connection = currentConnection() as EventTarget | undefined;
  connection?.addEventListener?.("change", changed);
  return () => connection?.removeEventListener?.("change", changed);
}

const costsNothing = (connection: Connection | undefined) => connection?.type === "wifi" || connection?.type === "ethernet";

/** A phone, rather than a tablet or a computer. */
export const isPhone = (userAgent: string) => /iPhone|iPod|Android.*Mobile/i.test(userAgent);

/** A phone that doesn't say it's on Wi-Fi, as an iPhone never does, counts as not: a video can use up a data plan. */
export function mayGetVideos(userAgent: string, connection: Connection | undefined) {
  if (!isPhone(userAgent)) return true;
  return !connection?.saveData && costsNothing(connection);
}

export const isOnWifi = () => costsNothing(currentConnection());
/** Whether there's Wi-Fi to wait for: the browser says what it's on, and it's something else. */
export const canWaitForWifi = () => typeof currentConnection()?.type === "string" && !isOnWifi();

export function videosMayComeNow() {
  return typeof navigator === "undefined" || mayGetVideos(navigator.userAgent, currentConnection());
}
