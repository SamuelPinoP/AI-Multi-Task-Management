// The Android app (SamuelPinoP/Multi, epic Multi#725): the switch that lets it sign in through AI
// Multi's OAuth server (#687) and use its API (#688) while the MCP endpoint stays off, and how
// sign-in and Connected apps recognize it. Nothing here imports Node or the database, so the root
// layout, the consent page and the Integrations page can use it.

type Env = Record<string, string | undefined>;

/** Where the app's API lives (#688). Its access tokens are bound to this address (RFC 8707), as AI apps' are to /api/mcp. */
export const MOBILE_API_PATH = "/api/mobile";

/** How the consent page and Connected apps name the app, whatever name it registers with. */
export const MOBILE_APP_NAME = "Multi for Android";
/** Letters on its tile, like the AI apps' tiles. */
export const MOBILE_APP_TILE = "Mu";
/** What Connected apps says beneath its name. */
export const MOBILE_APP_DESCRIPTION = "Syncs with the Multi app on your Android phone";

/**
 * The app's IDs (its `applicationId`). Its sign-in sends the person back to an address with that
 * scheme, com.example.multi:/oauth2redirect (RFC 8252, section 7.1), so an app that registers only
 * such addresses is this app, and anything it signs in to comes back to it. Multi#745 changes the ID
 * before the first release: add the new one here.
 */
export const MOBILE_APP_IDS: readonly string[] = ["com.example.multi"];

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
 * Whether a connected app is this one: sign-in names its grant MOBILE_APP_NAME, and the address it
 * returns to is its scheme alone, such as "com.example.multi". Only for how Connected apps shows it.
 */
export function isMobileAppConnection(app: { name: string; address: string | null }) {
  return app.name === MOBILE_APP_NAME && app.address !== null && MOBILE_APP_IDS.includes(app.address);
}
