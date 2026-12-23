/**
 * The AI Multi logo (#770), shared with Multi, the Android app (Multi#877): five
 * ribbon arrows woven together, in soft mint, seafoam and blue. One arrow is drawn
 * pointing up on a 100 x 100 grid and turned five times around (50, 50). Each goes
 * under the arrow before it and over the next, and reaches 47 from the middle. It
 * looks the same in light and dark, with nothing behind it; only the app icons put
 * it on a ground of its own.
 *
 * scripts/generate-app-icons.mjs draws every image of it from these values: the
 * favicon, the app icons, the notifications' badge, and the logo LogoMark shows.
 * Run it after changing one: brand.test.ts checks that the images still match.
 */

/** A color along a gradient, from 0 to 1, see-through where it has an opacity. */
export type LogoStop = { at: number; color: string; opacity?: number };
/** A gradient along the straight line between two points of the grid. */
export type LogoGradient = { from: readonly [number, number]; to: readonly [number, number]; stops: readonly LogoStop[] };

/** The arrow's five turns, in degrees around (50, 50). */
export const LOGO_TURNS = [0, 72, 144, 216, 288] as const;

/** One arrow: a ribbon with a sharp, swept-back head, cut where it goes under the arrow before it. */
export const LOGO_ARROW_PATH =
  "M40.81 61.37L28.41 52.36A17.5 17.5 0 0 1 21.2 38.21L21.2 25.6Q17.55 26.05 14.59 28.48Q12.5 30.2 13.64 27.75Q17.33 19.84 25.25 10.16Q26.2 9 27.15 10.16Q35.07 19.84 38.76 27.75Q39.9 30.2 37.81 28.48Q34.85 26.05 31.2 25.6L31.2 38.21A7.5 7.5 0 0 0 34.29 44.27L49.32 55.19Z";

/**
 * The color. It runs over all five arrows, from the top left to the bottom right, so
 * it stays where it is while an arrow turns.
 */
export const LOGO_COLOR: LogoGradient = {
  from: [22, 17],
  to: [78, 83],
  stops: [
    { at: 0, color: "#7accb6" },
    { at: 0.5, color: "#3d9d90" },
    { at: 1, color: "#33839b" },
  ],
};

/** The soft shadow on an arrow, where it goes under the one before it. It turns with the arrow. */
export const LOGO_SHADOW: LogoGradient & { path: string } = {
  path: "M40.81 61.37L35.2 57.29L43.71 51.11L49.32 55.19Z",
  from: [45.07, 58.28],
  to: [41.19, 52.94],
  stops: [
    { at: 0, color: "#0c5a53", opacity: 0.46 },
    { at: 0.45, color: "#0c5a53", opacity: 0.13 },
    { at: 1, color: "#0c5a53", opacity: 0 },
  ],
};

/** The soft light on an arrow, where it lies over the next one. It turns with the arrow. */
export const LOGO_LIGHT: LogoGradient & { path: string } = {
  path: "M40.81 61.37L30.11 53.6L35.99 45.51L47.32 53.74Z",
  from: [44.38, 57.78],
  to: [33.05, 49.55],
  stops: [
    { at: 0, color: "#ffffff", opacity: 0 },
    { at: 0.25, color: "#ffffff", opacity: 0.06 },
    { at: 0.5, color: "#ffffff", opacity: 0.2 },
    { at: 0.75, color: "#ffffff", opacity: 0.06 },
    { at: 1, color: "#ffffff", opacity: 0 },
  ],
};

/** The head's halves. The one that faces the top left is lighter, and the other darker. */
export const LOGO_HEAD = {
  left: "M26.2 25.6L21.2 25.6Q17.55 26.05 14.59 28.48Q12.5 30.2 13.64 27.75Q17.33 19.84 25.25 10.16Q25.72 9.58 26.2 9.58Z",
  right: "M26.2 25.6L31.2 25.6Q34.85 26.05 37.81 28.48Q39.9 30.2 38.76 27.75Q35.07 19.84 27.15 10.16Q26.68 9.58 26.2 9.58Z",
  lighter: { color: "#ffffff", opacity: 0.16 },
  darker: { color: "#0c5a53", opacity: 0.12 },
  /** The turns whose left half is the lighter one. */
  leftIsLighter: [0, 72] as readonly number[],
} as const;

/** The arrow for a logo in one color, such as the notifications' badge: a wider cut keeps the five apart. */
export const LOGO_ONE_COLOR_PATH =
  "M39.62 60.51L28.41 52.36A17.5 17.5 0 0 1 21.2 38.21L21.2 25.6Q17.55 26.05 14.59 28.48Q12.5 30.2 13.64 27.75Q17.33 19.84 25.25 10.16Q26.2 9 27.15 10.16Q35.07 19.84 38.76 27.75Q39.9 30.2 37.81 28.48Q34.85 26.05 31.2 25.6L31.2 38.21A7.5 7.5 0 0 0 34.29 44.27L48.13 54.33Z";

/**
 * A bolder arrow for images under 28 pixels, such as the browser tab's, where the one
 * above looks like a line with a dot on it: its head is an eighth wider, and its ribbon a
 * little. The script also widens the gaps between the arrows there.
 */
export const LOGO_SMALL_ARROW_PATH =
  "M40.13 61.37L28.18 52.69A17.9 17.9 0 0 1 20.8 38.21L20.8 26.6Q16.43 27.05 12.8 29.5Q10.7 30.2 11.84 27.75Q15.53 19.04 25.25 9.36Q26.2 8.2 27.15 9.36Q36.87 19.04 40.56 27.75Q41.7 30.2 39.6 29.5Q35.97 27.05 31.6 26.6L31.6 38.21A7.1 7.1 0 0 0 34.53 43.95L49.31 54.7Z";

/**
 * What the app icons put behind the logo, on a 72 x 72 grid (the part of an Android icon
 * that shows, in dp): pale seafoam from the top left to the bottom right, with a soft
 * round shadow in the middle. The logo's grid spans 54 of the 72, in the middle.
 */
export const LOGO_GROUND = {
  from: [0, 0],
  to: [72, 72],
  stops: [
    { at: 0, color: "#f2fbf8" },
    { at: 1, color: "#cbe6de" },
  ],
  shadow: {
    middle: [36, 38.5],
    radius: 32,
    stops: [
      { at: 0, color: "#84beb1", opacity: 0.34 },
      { at: 0.6, color: "#84beb1", opacity: 0.22 },
      { at: 1, color: "#84beb1", opacity: 0 },
    ],
  },
  logo: { left: 9, top: 9, width: 54 },
} as const;
