/** Path matching and page titles for the app shell's sidebar, bottom tabs and top bar. */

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

// Longer prefixes first, so /tasks/board wins over /tasks.
const pageTitles: Array<[prefix: string, title: string]> = [
  ["/ai", "AI"],
  ["/today", "My day"],
  ["/chats", "Chats"],
  ["/tasks/board", "Boards"],
  ["/tasks", "Tasks"],
  ["/events", "Calendar"],
  ["/notes", "Notes"],
  ["/board", "Boards"],
  ["/tree", "Tree view"],
  ["/projects", "Projects"],
  ["/planner", "Planner"],
  ["/goals", "Goals"],
  ["/roadmap", "Roadmap"],
  ["/trash", "Trash"],
  ["/account", "Account"],
];

/** Owner-only pages (#286). Only admins get their names, so nobody else finds one even in the hidden bar. */
const appAdminPageTitles: Array<[prefix: string, title: string]> = [
  ["/usage", "Free-tier usage"],
  ["/users", "Users"],
];

/** The Integrations page (#480) exists only while MCP_ENABLED or MOBILE_APP_ENABLED is on; otherwise its address is a 404 like any other. */
const integrationsPageTitles: Array<[prefix: string, title: string]> = [["/integrations", "Integrations"]];

/**
 * Pages that fill the screen and scroll inside, like the chats and the AI page (#308): on phones the
 * bottom tabs sit under them, not over them, and their own header is the only bar above them (#420).
 */
export function isFullHeightPage(pathname: string) {
  return pathname === "/chats" || pathname === "/ai" || /^\/projects\/[^/]+\/chat$/.test(pathname);
}

/** The top bar's title; project pages show "Projects / <name>". */
export function pageTitleFor(
  pathname: string,
  projects: Array<{ id: string; name: string }>,
  { appAdmin = false, integrations = false }: { appAdmin?: boolean; integrations?: boolean } = {},
): { parent?: string; title: string } {
  const projectMatch = pathname.match(/^\/projects\/([^/]+)/);
  if (projectMatch) {
    return { parent: "Projects", title: projects.find((project) => project.id === projectMatch[1])?.name ?? "Project" };
  }
  if (pathname === "/") return { title: "Home" };
  const titles = [...pageTitles, ...(appAdmin ? appAdminPageTitles : []), ...(integrations ? integrationsPageTitles : [])];
  const found = titles.find(([prefix]) => pathname === prefix || pathname.startsWith(`${prefix}/`));
  return { title: found?.[1] ?? "" };
}
