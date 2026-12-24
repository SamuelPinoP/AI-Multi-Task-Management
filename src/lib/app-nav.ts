/** Path matching for the app shell's sidebar, bottom tabs and top bar. */

export type NavMatch = {
  href: string;
  /** Only the exact path counts (for example /events, but not /events/calendar). */
  exact?: boolean;
  /** Extra paths that count as this item (for example /tasks/board and /tree for Boards). */
  match?: string[];
};

export function isNavItemActive(pathname: string, item: NavMatch) {
  const paths = [item.href, ...(item.match ?? [])];
  return paths.some((path) =>
    path === "/" || item.exact ? pathname === path : pathname === path || pathname.startsWith(`${path}/`),
  );
}

/**
 * Pages that fill the screen and scroll inside, like the chats and the AI page (#308): on phones the
 * bottom tabs sit under them, not over them.
 */
export function isFullHeightPage(pathname: string) {
  return pathname === "/chats" || pathname === "/ai" || isProjectChatPage(pathname);
}

function isProjectChatPage(pathname: string) {
  return /^\/projects\/[^/]+\/chat$/.test(pathname);
}

/**
 * An open chat: a project's or a person's on the Chats page, by its address, or a project's own chat page. On phones
 * and tablets its header, with a back arrow and who it's with, takes the place of the app's bar (#420, #779).
 */
export function isOpenChat(pathname: string, searchParams: Pick<URLSearchParams, "get">) {
  if (pathname === "/chats") return Boolean(searchParams.get("project") || searchParams.get("person"));
  return isProjectChatPage(pathname);
}
