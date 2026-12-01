// Kept free of server-only imports so it can be unit tested with plain Node, and so the start page can import its types.
import { fromThisSite } from "@/lib/same-site";

/** Crawlers, link previews and page audits that run scripts still get no workspace. */
const AUTOMATED = /bot|crawl|spider|slurp|lighthouse|facebookexternalhit|embedly|preview/i;

/** What starting a guest workspace from the start page answers (`startGuestWorkspace` in `@/lib/guest-start`). */
export type GuestStartResult =
  | { started: true }
  | { error: "guest-disabled" | "cross-site" | "automated" | "signed-in" }
  | { error: "rate-limited"; retryAfterSeconds: number };

/**
 * Why a request may not start a guest workspace, before anything is looked up: guest workspaces are off,
 * it doesn't come from this site's own page (a guest session must never replace someone's from elsewhere),
 * or a crawler sent it.
 */
export function guestStartRefusal(enabled: boolean, headers: Pick<Headers, "get">): "guest-disabled" | "cross-site" | "automated" | null {
  if (!enabled) return "guest-disabled";
  if (!fromThisSite({ headers })) return "cross-site";
  if (AUTOMATED.test(headers.get("user-agent") ?? "")) return "automated";
  return null;
}
