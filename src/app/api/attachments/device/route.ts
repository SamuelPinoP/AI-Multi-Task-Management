import { checkedIn, filesOnlyHere } from "@/lib/attachments/api";
import { thisDevice } from "@/lib/attachments/mailbox";
import { requireApiUser } from "@/lib/auth";

// A push message to people's phones may wait up to PHONE_PUSH_WINDOW_MS after the response (#689).
export const maxDuration = 60;

/** This browser, or null when nobody is signed in on it. */
async function browser() {
  const user = await requireApiUser();
  return user && thisDevice(user.id);
}

/** This browser checks in about attached files (#743), when the pages' `files` says to (src/lib/workspace-nav.ts). */
export async function POST(req: Request) {
  return checkedIn(req, await browser());
}

/** The files only this browser has, asked before logging out of it. */
export async function GET() {
  return filesOnlyHere(await browser());
}
