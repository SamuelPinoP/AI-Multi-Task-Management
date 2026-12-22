// The Android app (SamuelPinoP/Multi, epic Multi#725): the switch that lets it sign in through AI
// Multi's OAuth server (#687) and use its API (#688) while the MCP endpoint stays off, and how
// sign-in and Connected apps recognize it. Nothing here imports Node or the database, so the root
// layout, the consent page and the Integrations page can use it.

type Env = Record<string, string | undefined>;

/** Where the app's API lives (#688). Its access tokens are bound to this address (RFC 8707), as AI apps' are to /api/mcp. */
export const MOBILE_API_PATH = "/api/mobile";

/**
 * How AI Multi's pages name the app, whatever name it registers with (Multi#745, #737). The Privacy
 * Policy writes it out, so a new name changes the policy and LEGAL_LAST_UPDATED too.
 */
export const MOBILE_APP_NAME = "AI Multi for Android";
/** The names sign-in gave the app before. Grants keep the name they were made under. */
const FORMER_MOBILE_APP_NAMES: readonly string[] = ["Multi for Android"];
/** What Connected apps says beneath its name. */
export const MOBILE_APP_DESCRIPTION = "Syncs with the AI Multi app on your Android phone";

/**
 * The app's IDs (its `applicationId`, Multi#745): release builds; debug builds, once the app is on
 * Google Play; and the ID from before Multi#745, which debug builds keep until then. Its sign-in
 * sends the person back to an address with that scheme, such as
 * io.github.samuelpinop.aimulti:/oauth2redirect (RFC 8252, section 7.1), so an app that registers
 * only such addresses is this app, and anything it signs in to comes back to it.
 */
export const MOBILE_APP_IDS: readonly string[] = ["io.github.samuelpinop.aimulti", "io.github.samuelpinop.aimulti.debug", "com.example.multi"];

/** The switch: anything but "true" keeps the app's sign-in and its API off, as answers of 404. */
export function isMobileAppEnabled(env: Env) {
  return env.MOBILE_APP_ENABLED?.trim() === "true";
}

/** Whether sign-in may send someone back to this address for the app: its own scheme, one of its IDs. */
export function isMobileAppRedirect(uri: string) {
  let protocol: string;
  try {
    protocol = new URL(uri).protocol;
  } catch {
    return false;
  }
  return MOBILE_APP_IDS.includes(protocol.slice(0, -1));
}

/**
 * Whether a connected app is this one: sign-in names its grant MOBILE_APP_NAME, or a name the app
 * had when the grant was made, and the address it returns to is its scheme alone, such as
 * "io.github.samuelpinop.aimulti". Only for how Connected apps shows it.
 */
export function isMobileAppConnection(app: { name: string; address: string | null }) {
  const named = app.name === MOBILE_APP_NAME || FORMER_MOBILE_APP_NAMES.includes(app.name);
  return named && app.address !== null && MOBILE_APP_IDS.includes(app.address);
}

/**
 * The grants `isMobileAppConnection` recognizes, as a filter on McpGrant: whether someone has the app
 * connected, so their open pages listen for what it changes (#744). Never for what a request may do.
 */
export const MOBILE_APP_GRANTS = {
  clientName: { in: [MOBILE_APP_NAME, ...FORMER_MOBILE_APP_NAMES] },
  clientAddress: { in: [...MOBILE_APP_IDS] },
};
