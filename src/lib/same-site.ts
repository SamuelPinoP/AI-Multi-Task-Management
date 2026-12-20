// Kept free of server-only imports so it can be unit tested with plain Node.
import { originFromHeaders } from "@/lib/mcp/connect";

/**
 * Whether a request comes from this site's own pages. Browsers say so in Sec-Fetch-Site; older ones
 * send an Origin, which must be this host. Forms whose answer acts on the session use it, so another
 * site can't submit them for a signed-in visitor.
 */
export function fromThisSite(request: { headers: { get(name: string): string | null } }) {
  const site = request.headers.get("sec-fetch-site");
  if (site) return site === "same-origin";
  const origin = request.headers.get("origin");
  try {
    return Boolean(origin) && new URL(origin!).host === request.headers.get("host");
  } catch {
    return false;
  }
}

/**
 * Where `path` is on the address the browser used: the Host header's, which Vercel, next start and
 * next dev all pass on. next dev's request.url always says localhost, so a redirect built from it sent
 * the Android emulator, which opens the computer's dev server at 10.0.2.2, to a page it can't reach (#687).
 */
export function urlOnThisSite(request: { url: string; headers: { get(name: string): string | null } }, path: string) {
  return new URL(path, originFromHeaders(request.headers) ?? request.url);
}
