/**
 * The AI Multi logo (#716), shared with Multi, the Android app (Multi#848):
 * five white "dart" arrows that turn counterclockwise round a white hub, on
 * seafoam. One arrow is drawn on a 100 x 100 grid and turned five times
 * around (50, 50). scripts/generate-app-icons.mjs draws every image of it from
 * the same paths: the favicon, the app icons, and the logo LogoMark shows, an
 * image fitted to the pixels of each size and display scale under 2x and the
 * drawing from 2x up (#732). brand.test.ts checks that they still match.
 */

/** The tile's seafoam. It stays the same in both themes; white on it is 3.00:1. */
export const BRAND_SEAFOAM = "#3ea590";
/** The arrows and the hub. */
export const LOGO_INK = "#ffffff";

/** One arrow: a curved tail 14.2 from the middle, and a sharp, swept-back head 46 from it. */
export const LOGO_ARROW_PATH =
  "M39.80 30.06L30.98 30.06A27.06 27.06 0 0 0 11.52 38.32L9.54 31.45L4.17 53.90L24.94 46.32L18.01 44.59A18.04 18.04 0 0 1 30.98 39.08L40.92 39.08A14.20 14.20 0 0 1 45.62 36.49Z";
/** The hub: a circle of radius 11 in the middle. */
export const LOGO_HUB_PATH = "M39 50A11 11 0 1 0 61 50A11 11 0 1 0 39 50Z";
/** The arrow's five turns, in degrees around (50, 50). */
export const LOGO_TURNS = [0, 72, 144, 216, 288] as const;

/** The logo on the 48 x 48 tile: 100 units span 38.77, as Multi's 21 on its 26 tile. */
export const LOGO_TILE_TRANSFORM = "translate(24 24) scale(0.3877) translate(-50 -50)";
