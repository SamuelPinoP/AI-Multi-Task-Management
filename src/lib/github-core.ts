/**
 * A project's GitHub repository: reading what the owner typed to link a public
 * one (SMART-12), and shaping GitHub's REST API answers for the project page.
 * No server-only imports; src/lib/github.ts fetches public repositories, and
 * src/lib/github-app.ts the ones connected through the AI Multi app (#487).
 */

const OWNER = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const NAME = /^[A-Za-z0-9._-]{1,100}$/;

/**
 * "owner/name" from what someone pastes: `owner/name`, a github.com URL
 * (with or without https://, .git, or a path after the name), or null.
 */
export function parseGithubRepo(input: unknown): string | null {
  if (typeof input !== "string") return null;
  let value = input.trim();
  if (!value) return null;
  value = value.replace(/^git@github\.com:/i, "");
  value = value.replace(/^(?:https?:\/\/)?(?:www\.)?github\.com\//i, "");
  const [owner, rawName] = value.split(/[/?#]/);
  const name = rawName?.replace(/\.git$/i, "");
  if (!owner || !name || !OWNER.test(owner) || !NAME.test(name) || name === "." || name === "..") return null;
  return `${owner}/${name}`;
}

/**
 * The pull request or issue a pasted address opens, or null: https://github.com/owner/name/pull/12, with or without what
 * follows the number in the address bar (/files, #issuecomment-1), or the same with /issues/.
 */
export function parseGithubItemUrl(input: unknown): { repo: string; kind: "PULL_REQUEST" | "ISSUE"; number: number } | null {
  if (typeof input !== "string") return null;
  const match = /^(?:https?:\/\/)?(?:www\.)?github\.com\/([^/?#]+\/[^/?#]+)\/(pull|issues)\/(\d{1,9})(?:[/?#]|$)/i.exec(input.trim());
  const repo = match && parseGithubRepo(match[1]);
  const number = Number(match?.[3]);
  if (!match || !repo || number < 1) return null;
  return { repo, kind: match[2].toLowerCase() === "pull" ? "PULL_REQUEST" : "ISSUE", number };
}

export function githubRepoUrl(repo: string) {
  return `https://github.com/${repo}`;
}

/** What every request to GitHub's REST API says about itself. */
export const GITHUB_API_HEADERS = {
  Accept: "application/vnd.github+json",
  "X-GitHub-Api-Version": "2022-11-28",
  "User-Agent": "AI-Multi",
};

/** "owner/name" as it goes in an API address. */
export function githubRepoPath(repo: string) {
  return repo.split("/").map(encodeURIComponent).join("/");
}

/** What the panel lists, after the repository's address. The issues list also holds pull requests, hence more of them. */
export const LATEST_PULLS = "/pulls?state=open&sort=updated&direction=desc&per_page=5";
export const LATEST_ISSUES = "/issues?state=open&sort=updated&direction=desc&per_page=15";

/** Only links into github.com are shown, whatever the API answers. */
export function safeGithubUrl(value: unknown, fallback: string) {
  return typeof value === "string" && value.startsWith("https://github.com/") ? value : fallback;
}

export type GithubItem = {
  number: number;
  title: string;
  url: string;
  author: string | null;
  updatedAt: string;
  draft: boolean;
};

export type GithubSummary = {
  repo: string;
  url: string;
  private: boolean;
  description: string | null;
  stars: number;
  forks: number;
  /** GitHub counts open issues and pull requests together. */
  openItems: number;
  pushedAt: string | null;
  archived: boolean;
  pulls: GithubItem[];
  issues: GithubItem[];
};

/** The last three are the app's (#487): it was uninstalled or suspended on GitHub, or can't open this repository any more. */
export type GithubProblem = "not-found" | "rate-limited" | "unavailable" | "uninstalled" | "suspended" | "not-included";

type ApiRepo = {
  full_name?: unknown;
  html_url?: unknown;
  description?: unknown;
  stargazers_count?: unknown;
  forks_count?: unknown;
  open_issues_count?: unknown;
  pushed_at?: unknown;
  archived?: unknown;
  private?: unknown;
};

type ApiItem = {
  number?: unknown;
  title?: unknown;
  html_url?: unknown;
  user?: { login?: unknown } | null;
  updated_at?: unknown;
  draft?: unknown;
  pull_request?: unknown;
};

const count = (value: unknown) => (typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0);

function toItem(item: ApiItem, repo: string): GithubItem | null {
  if (typeof item.number !== "number" || typeof item.title !== "string") return null;
  return {
    number: item.number,
    title: item.title,
    url: safeGithubUrl(item.html_url, `${githubRepoUrl(repo)}/issues/${item.number}`),
    author: typeof item.user?.login === "string" ? item.user.login : null,
    updatedAt: typeof item.updated_at === "string" ? item.updated_at : "",
    draft: item.draft === true,
  };
}

/**
 * Builds the summary from `GET /repos/{repo}`, `/pulls` and `/issues` (the
 * issues list also holds pull requests, which are dropped there).
 */
export function summarizeGithubRepo(repo: string, apiRepo: ApiRepo, pulls: ApiItem[], issues: ApiItem[], limit = 5): GithubSummary {
  const fullName = typeof apiRepo.full_name === "string" && parseGithubRepo(apiRepo.full_name) ? apiRepo.full_name : repo;
  const items = (list: ApiItem[]) =>
    list
      .map((item) => toItem(item, fullName))
      .filter((item): item is GithubItem => item !== null)
      .slice(0, limit);
  return {
    repo: fullName,
    url: safeGithubUrl(apiRepo.html_url, githubRepoUrl(fullName)),
    private: apiRepo.private === true,
    description: typeof apiRepo.description === "string" && apiRepo.description.trim() ? apiRepo.description.trim() : null,
    stars: count(apiRepo.stargazers_count),
    forks: count(apiRepo.forks_count),
    openItems: count(apiRepo.open_issues_count),
    pushedAt: typeof apiRepo.pushed_at === "string" ? apiRepo.pushed_at : null,
    archived: apiRepo.archived === true,
    pulls: items(Array.isArray(pulls) ? pulls : []),
    issues: items((Array.isArray(issues) ? issues : []).filter((item) => !item.pull_request)),
  };
}

/** What an unsuccessful GitHub answer means for the reader. */
export function githubProblemFor(status: number): GithubProblem {
  if (status === 404) return "not-found";
  if (status === 403 || status === 429) return "rate-limited";
  return "unavailable";
}

/** Whether the connection itself is broken, so connecting again fixes it. The other problems pass on their own. */
export function needsGithubReconnect(problem: GithubProblem | undefined) {
  return problem === "uninstalled" || problem === "suspended" || problem === "not-included";
}

export function describeGithubProblem(problem: GithubProblem, repo: string) {
  if (problem === "not-found") return `GitHub doesn't show a public repository called ${repo}. It may be private, renamed or deleted.`;
  if (problem === "rate-limited") return "GitHub is limiting requests right now. The latest issues and pull requests will show again soon.";
  if (problem === "uninstalled") return `AI Multi was uninstalled on GitHub, so it can't read ${repo} any more.`;
  if (problem === "suspended") return `AI Multi is suspended on GitHub, so it can't read ${repo} until the suspension is lifted there.`;
  if (problem === "not-included") return `AI Multi can't read ${repo} any more. It was taken out of the repositories the app can open on GitHub, or deleted.`;
  return "GitHub couldn't be reached. The latest issues and pull requests will show again soon.";
}

/** The same for something a person just asked for, and can ask for again: connecting, Sync now, a pasted address. */
export function describeGithubFailure(problem: GithubProblem, repo: string) {
  if (needsGithubReconnect(problem)) return describeGithubProblem(problem, repo);
  return problem === "rate-limited" ? "GitHub is limiting requests right now. Try again in a few minutes." : "GitHub couldn't be reached. Try again.";
}
