// Which devices still need an attached file, and which one sends it (#743). Plain functions, so the server's queries
// (mailbox.ts) stay simple and these rules are unit tested.

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

/** How long a file can stay in the cloud waiting for a device. */
export const WAITING_DAYS = 7;
/**
 * The daily cleanup deletes what would be older than that before it runs again. It runs once a day, at any minute of its
 * hour, so two runs can be 25 hours apart.
 */
export const WAITING_CLEANUP_MS = WAITING_DAYS * DAY - 25 * 60 * MINUTE;
/** How long the devices of whoever asked for a file have to send it before other people's may. */
export const OWN_DEVICES_FIRST_MS = 20_000;
/** When a device with a file there's no room for asks again, in seconds. */
export const NO_ROOM_AGAIN_SECONDS = 5 * 60;

/** A note or task, with who made it and its project's people. */
export type SharedItem = { userId: string; project: { userId: string; members: { userId: string | null }[] } | null };

/** Everyone whose devices get a note's or task's files: its project's owner and members, or who made it when it's in none. */
export function peopleWhoGet({ userId, project }: SharedItem) {
  const people = project ? [project.userId, ...project.members.map((member) => member.userId)] : [userId];
  return [...new Set(people.filter((id): id is string => Boolean(id)))];
}

/** Whether any of those people is signed in somewhere that neither has the file nor had it removed. */
export function isStillNeeded(people: string[], signIns: { id: string; userId: string }[], served: (string | null)[]) {
  return signIns.some((signIn) => people.includes(signIn.userId) && !served.includes(signIn.id));
}

/**
 * How many milliseconds a device waits before it sends a file someone asked for. That person's own devices come first,
 * so other people's wait a little, unless none of the person's has it.
 */
export function sendsIn(
  file: { askedAt: Date; askedById: string | null; holders: { deviceId: string; userId: string }[] },
  device: { id: string; userId: string },
  now: Date,
) {
  const { askedAt, askedById, holders } = file;
  if (!askedById || askedById === device.userId || !holders.some((holder) => holder.userId === askedById)) return 0;
  return Math.max(0, askedAt.getTime() + OWN_DEVICES_FIRST_MS - now.getTime());
}

/** What a device's word about its files changes in the record of them. */
export function reconcile({ held, visible, recorded }: { held: string[]; visible: Set<string>; recorded: { attachmentId: string; removedAt: Date | null }[] }) {
  const here = new Set(held);
  const known = new Map(recorded.map((copy) => [copy.attachmentId, copy]));
  return {
    /** Files the device deletes. */
    drop: held.filter((id) => !visible.has(id)),
    /** Files it has that weren't recorded, or were recorded as removed from it. */
    gained: held.filter((id) => visible.has(id) && (!known.has(id) || known.get(id)!.removedAt)),
    /** Records of files it no longer has, or may no longer have. One removed on purpose stays recorded, so it isn't sent again. */
    lost: recorded.filter(({ attachmentId, removedAt }) => !visible.has(attachmentId) || (!here.has(attachmentId) && !removedAt)).map((copy) => copy.attachmentId),
  };
}

/** The soonest of several times to ask again, in whole seconds, or null when there's none. */
export function soonest(delays: number[]) {
  return delays.length ? Math.max(1, Math.ceil(Math.min(...delays) / 1000)) : null;
}
