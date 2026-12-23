// The pure parts of connecting a repository through the AI Multi app on GitHub (#487), kept free of server imports so
// the panel can share them and unit tests can run them. The server's half is in src/lib/github-connect.ts.

/** A repository someone may connect: both the app and their own GitHub account can open it. */
export type GithubRepositoryChoice = {
  id: string;
  /** "owner/name" */
  name: string;
  private: boolean;
  /** The app's installation that can open it. The browser never gets it: nothing there needs it. */
  installationId: string;
};

/** The most repositories the picker lists. Past this, choosing fewer of them on GitHub brings the rest within reach. */
export const MAX_GITHUB_CHOICES = 1000;

/** How long the picker's list lasts, and how long one trip to GitHub and back can take. */
export const GITHUB_CONNECT_MINUTES = 60;

/** Reads the picker's list back from the database, leaving out anything that isn't a repository. */
export function readGithubChoices(value: unknown): GithubRepositoryChoice[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is GithubRepositoryChoice => {
    if (!item || typeof item !== "object") return false;
    const { id, name, private: isPrivate, installationId } = item as Record<string, unknown>;
    return typeof id === "string" && typeof name === "string" && typeof isPrivate === "boolean" && typeof installationId === "string";
  });
}

/** The repository a project is connected to through the AI Multi app, as pages know it: its name, "owner/name", and whether its new issues become tasks (#488). */
export type ConnectedRepository = { repo: string; syncIssues: boolean };

/** Left out of a project's answers to the browser: how the server opens its repository and how far its sync got (#283), which no page needs. */
export const OMIT_GITHUB_CONNECTION = {
  githubInstallationId: true,
  githubRepositoryId: true,
  githubConnectedAt: true,
  githubSyncStartedAt: true,
  githubSyncedAt: true,
  githubPullsEtag: true,
  githubIssuesEtag: true,
  githubRunsEtag: true,
  githubDefaultBranch: true,
  githubIssuesSince: true,
} as const;

/** One trip to GitHub, remembered in a cookie that only /api/github reads. */
export type GithubTrip = {
  /** Which of GitHub's pages the browser went to: the person's account, or installing the app. */
  step: "account" | "install";
  /** Comes back in the address, which proves that this browser started the trip. */
  state: string;
  /** PKCE's secret for the account step. */
  codeVerifier: string;
  projectId: string;
  userId: string;
  /** Whether this trip already went by the install page, so finding nothing installed ends it instead of starting over. */
  installed: boolean;
};

export function readGithubTrip(cookie: string | undefined): GithubTrip | null {
  if (!cookie) return null;
  try {
    const trip = JSON.parse(cookie) as Partial<GithubTrip>;
    const texts = [trip.state, trip.codeVerifier, trip.projectId, trip.userId];
    if ((trip.step === "account" || trip.step === "install") && typeof trip.installed === "boolean" && texts.every((text) => typeof text === "string" && text)) {
      return trip as GithubTrip;
    }
  } catch {
    // A cookie that isn't ours: start over.
  }
  return null;
}

/** How a trip to GitHub ended, in the address it comes back to (`?github=`): the project's page, or the Projects page. */
const ARRIVALS = {
  /** The picker opens by itself, so there's nothing to say. */
  choose: "",
  cancelled: "You cancelled on GitHub, so nothing was connected.",
  requested: "GitHub asked the organization's owners to approve AI Multi. Connect again once they have.",
  busy: "That's a lot of tries in a short time. Wait a few minutes, then connect again.",
  failed: "Connecting to GitHub didn't work. Try again.",
  /** Not from a project here: the app was installed, or its repositories changed, on GitHub's own pages. */
  installed: "GitHub saved the repositories AI Multi can open. To use one, open a project and connect it.",
} as const;

export type GithubArrival = keyof typeof ARRIVALS;

export function readGithubArrival(value: unknown): GithubArrival | null {
  return typeof value === "string" && Object.hasOwn(ARRIVALS, value) ? (value as GithubArrival) : null;
}

/** What to say about it, or "" when there's nothing to say. */
export function describeGithubArrival(arrival: GithubArrival | null): string {
  return arrival ? ARRIVALS[arrival] : "";
}
