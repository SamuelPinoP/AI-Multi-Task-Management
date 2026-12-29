// Draws the app's icons from the AI Multi logo (#770): the installable app's icons
// and the notifications' badge in public/icons, the browser tab's src/app/favicon.ico,
// and the logo the app shows (LogoMark), public/icons/logo-*.png and logo.svg.
// Run `node scripts/generate-app-icons.mjs` after changing the artwork, which is in
// src/lib/brand.ts; the files are committed, and src/lib/brand.test.ts checks them.
// sharp comes with Next.js, and tsx reads the TypeScript.
//
// Small sizes (#732). Scaled down to 16 to 84 pixels, the drawing falls between
// pixels: its edges go soft, and the thin gaps where one arrow goes under another
// close, so the middle blurs into one shape. Icon designers draw each small size on its
// own pixel grid, as fonts are hinted, and ship an image for each, so the screen shows
// one pixel for pixel. This script does the same from the one drawing (fitting() below).
// For each size the gaps get a width the eye can see, and each arrow moves by up to
// half a pixel to where it looks most like the drawing seen at that size (compared
// after a slight blur, as the eye sees it) with the fewest half-lit pixels, in one
// piece and not touching its neighbors. A contrast curve then firms up the edges.
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import { tsImport } from "tsx/esm/api";

const root = process.cwd();
const {
  LOGO_ARROW_PATH,
  LOGO_COLOR,
  LOGO_GROUND,
  LOGO_HEAD,
  LOGO_LIGHT,
  LOGO_ONE_COLOR_PATH,
  LOGO_SHADOW,
  LOGO_SMALL_ARROW_PATH,
  LOGO_TURNS,
} = await tsImport("../src/lib/brand.ts", import.meta.url);

const svg = (grid, body, width = grid) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${width}" viewBox="0 0 ${grid} ${grid}">${body}</svg>`;

const along = ({ from, to }) => `gradientUnits="userSpaceOnUse" x1="${from[0]}" y1="${from[1]}" x2="${to[0]}" y2="${to[1]}"`;
const stopsOf = ({ stops }) =>
  stops
    .map(({ at, color, opacity }) => `<stop offset="${at}" stop-color="${color}"${opacity === undefined ? "" : ` stop-opacity="${opacity}"`}/>`)
    .join("");

/** The parts of an arrow. One color runs over all five, so each arrow's gradient turns back as far as the arrow turns. */
const parts = (arrowPath = LOGO_ARROW_PATH) =>
  `<defs>${LOGO_TURNS.map((turn) =>
    turn === 0
      ? `<linearGradient id="color0" ${along(LOGO_COLOR)}>${stopsOf(LOGO_COLOR)}</linearGradient>`
      : `<linearGradient id="color${turn}" href="#color0" gradientTransform="rotate(${-turn} 50 50)"/>`,
  ).join("")}<linearGradient id="shade" ${along(LOGO_SHADOW)}>${stopsOf(LOGO_SHADOW)}</linearGradient>` +
  `<linearGradient id="light" ${along(LOGO_LIGHT)}>${stopsOf(LOGO_LIGHT)}</linearGradient>` +
  `<path id="arrow" d="${arrowPath}"/><path id="under" fill="url(#shade)" d="${LOGO_SHADOW.path}"/>` +
  `<path id="over" fill="url(#light)" d="${LOGO_LIGHT.path}"/>` +
  `<path id="left" d="${LOGO_HEAD.left}"/><path id="right" d="${LOGO_HEAD.right}"/></defs>`;

/** One arrow in its colors. */
function arrow(turn) {
  const half = ({ color, opacity }) => `fill="${color}" fill-opacity="${opacity}"`;
  const { lighter, darker, leftIsLighter } = LOGO_HEAD;
  const [left, right] = leftIsLighter.includes(turn) ? [lighter, darker] : [darker, lighter];
  return (
    `<g transform="rotate(${turn} 50 50)"><use href="#arrow" fill="url(#color${turn})"/><use href="#under"/><use href="#over"/>` +
    `<use href="#left" ${half(left)}/><use href="#right" ${half(right)}/></g>`
  );
}

/** One arrow in white, `wider` units wider all round. */
const whiteArrow = (turn, arrowPath, wider = 0) =>
  `<path transform="rotate(${turn} 50 50)" d="${arrowPath}" fill="#ffffff"${
    wider ? ` stroke="#ffffff" stroke-width="${2 * wider}" stroke-linejoin="round"` : ""
  }/>`;

const arrows = LOGO_TURNS.map(arrow).join("");
const logo = parts() + arrows;
// Push notifications' badge (#401). Android keeps only its alpha channel, so it's the
// logo in one color, filling the 24 dp icon.
const badge = LOGO_TURNS.map((turn) => whiteArrow(turn, LOGO_ONE_COLOR_PATH)).join("");

// The app icons put the logo on pale seafoam, with a soft shadow behind it.
const { shadow, logo: place } = LOGO_GROUND;
const iconParts =
  `${parts()}<defs><linearGradient id="ground" ${along(LOGO_GROUND)}>${stopsOf(LOGO_GROUND)}</linearGradient>` +
  `<radialGradient id="shadow" gradientUnits="userSpaceOnUse" cx="${shadow.middle[0]}" cy="${shadow.middle[1]}" r="${shadow.radius}">${stopsOf(shadow)}</radialGradient></defs>`;
const icon = (ground) =>
  `<rect ${ground} fill="url(#ground)"/>` +
  `<circle cx="${shadow.middle[0]}" cy="${shadow.middle[1]}" r="${shadow.radius}" fill="url(#shadow)"/>` +
  `<g transform="translate(${place.left} ${place.top}) scale(${place.width / 100})">${arrows}</g>`;
const rounded = iconParts + icon('width="72" height="72" rx="18"');
// iOS rounds the corners itself and shows transparency as black.
const square = iconParts + icon('width="72" height="72"');
// Phones cut a maskable icon to a shape of their own, and keep what's inside the circle
// of 40% of its size. Chrome spreads one over 82.5 dp of an Android icon, whose middle 72
// show, so at 72/82.5 the logo is as big there as in the Android app. Its heads reach 31%
// of the icon's size from the middle.
const maskable = `${iconParts}<g transform="translate(36 36) scale(${72 / 82.5}) translate(-36 -36)">${icon('x="-6" y="-6" width="84" height="84"')}</g>`;

/** A drawing on a square grid, `size` px wide. */
const drawn = (grid, body, size) => sharp(Buffer.from(svg(grid, body, size)));
const png = (image) => image.png({ compressionLevel: 9, adaptiveFiltering: true }).toBuffer();

/** A .ico file holding PNG images, which every current browser reads. */
function ico(images) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);
  let offset = header.length + 16 * images.length;
  const entries = images.map(({ size, data }) => {
    const entry = Buffer.alloc(16);
    entry.writeUInt8(size, 0);
    entry.writeUInt8(size, 1);
    entry.writeUInt16LE(1, 4);
    entry.writeUInt16LE(32, 6);
    entry.writeUInt32LE(data.length, 8);
    entry.writeUInt32LE(offset, 12);
    offset += data.length;
    return entry;
  });
  return Buffer.concat([header, ...entries, ...images.map((image) => image.data)]);
}

// The tab icon: 16 px at the display scales from 100% to 400%. Browsers take the
// image of the exact size when there is one. Chrome asks for 16 px at 100% and 32 px
// at the others, and it reads only the eight largest images of the file: with ten, a
// tab at 100% showed the 24 px one scaled down (#770).
const TAB_SIZES = [16, 20, 24, 28, 32, 40, 48, 64];
// The logo in the app: LogoMark's sizes in CSS pixels, and the display scales
// under 2x, each with an image (its srcset). From 2x up it shows logo.svg.
const APP_SIZES = [28, 32, 36, 48];
const APP_SCALES = [1, 1.25, 1.5, 1.75];
const APP_PIXELS = [...new Set(APP_SIZES.flatMap((size) => APP_SCALES.map((scale) => size * scale)))].sort((a, b) => a - b);

/**
 * How the logo is fitted to `size` px: the arrow it's drawn with, the gap in pixels where
 * one goes under another, and how much of a pixel an arrow covers before it counts as lit
 * when they're kept apart. Under 28 px it's the bolder arrow, whose ribbon is only two
 * pixels wide: a gap as wide as a pixel would break it up. At 28 and 32 px a whole pixel
 * parts the arrows, which also lasts when Chrome scales the 32 px one down for a tab. From
 * 35 px up a thinner line is enough, and closer to the drawing's. Chosen by eye against
 * the drawing, on light and on dark.
 */
function fitting(size) {
  if (size < 28) return { arrowPath: LOGO_SMALL_ARROW_PATH, gap: 0.7, lit: 0.7 };
  if (size < 35) return { arrowPath: LOGO_ARROW_PATH, gap: 1, lit: 0.5 };
  return { arrowPath: LOGO_ARROW_PATH, gap: 0.85, lit: 0.7 };
}
// The contrast curve: under 15% coverage goes to none, over 85% to full.
const CURVE = [0.15, 0.85];

const SAMPLES = 8; // Each pixel is measured from 8 x 8 samples.

/** How much of each sample (0 to 1) a drawing on the logo's grid covers, at `size` px. */
async function samples(size, body) {
  const alpha = await drawn(100, body, size * SAMPLES).ensureAlpha().extractChannel(3).raw().toBuffer();
  return Float32Array.from(alpha, (value) => value / 255);
}

/** Sums of the samples above and left of each sample's corner, to add up any box at once. */
function sums(values, width) {
  const table = new Float64Array((width + 1) ** 2);
  for (let y = 0; y < width; y += 1) {
    let row = 0;
    for (let x = 0; x < width; x += 1) {
      row += values[y * width + x];
      table[(y + 1) * (width + 1) + x + 1] = table[y * (width + 1) + x + 1] + row;
    }
  }
  return table;
}

/** Each pixel's coverage with the drawing moved by (dx, dy) samples. */
function moved(table, size, dx, dy) {
  const width = size * SAMPLES;
  const at = (x, y) => table[Math.min(width, Math.max(0, y)) * (width + 1) + Math.min(width, Math.max(0, x))];
  const coverage = new Float64Array(size * size);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const [left, top] = [x * SAMPLES - dx, y * SAMPLES - dy];
      const [right, bottom] = [left + SAMPLES, top + SAMPLES];
      coverage[y * size + x] = (at(right, bottom) - at(left, bottom) - at(right, top) + at(left, top)) / SAMPLES ** 2;
    }
  }
  return coverage;
}

/** A slight blur, roughly how the eye sees pixels this small. */
function blur(coverage, size) {
  const weights = [-2, -1, 0, 1, 2].map((offset) => Math.exp(-(offset ** 2) / (2 * 0.6 ** 2)));
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  const clamp = (value) => Math.min(size - 1, Math.max(0, value));
  const across = new Float64Array(size * size);
  const blurred = new Float64Array(size * size);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      across[y * size + x] = weights.reduce((sum, weight, index) => sum + weight * coverage[y * size + clamp(x + index - 2)], 0) / total;
    }
  }
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      blurred[y * size + x] = weights.reduce((sum, weight, index) => sum + weight * across[clamp(y + index - 2) * size + x], 0) / total;
    }
  }
  return blurred;
}

/** A pixel and the pixels touching it, corners included. */
function around(pixel, size) {
  const [x, y] = [pixel % size, Math.floor(pixel / size)];
  const pixels = [];
  for (let ny = Math.max(0, y - 1); ny <= Math.min(size - 1, y + 1); ny += 1) {
    for (let nx = Math.max(0, x - 1); nx <= Math.min(size - 1, x + 1); nx += 1) pixels.push(ny * size + nx);
  }
  return pixels;
}

/** The pixels covered at least this much. */
const litPixels = (coverage, lit) => [...coverage.keys()].filter((pixel) => coverage[pixel] >= lit);

/** How many separate shapes these pixels make, pixels touching at corners counting as one. */
function shapeCount(pixels, size) {
  const left = new Set(pixels);
  let count = 0;
  for (const start of pixels) {
    if (!left.delete(start)) continue;
    count += 1;
    const stack = [start];
    while (stack.length) for (const next of around(stack.pop(), size)) if (left.delete(next)) stack.push(next);
  }
  return count;
}

/** The 40 best places for one arrow, up to half a pixel from its own, where it stays in one piece. */
function places({ values, drawing }, size, lit) {
  const [low, high] = CURVE;
  const table = sums(values, size * SAMPLES);
  const reach = SAMPLES / 2;
  const options = [];
  for (let dy = -reach; dy <= reach; dy += 1) {
    for (let dx = -reach; dx <= reach; dx += 1) {
      const coverage = moved(table, size, dx, dy).map((value) => Math.min(1, Math.max(0, (value - low) / (high - low))));
      const on = litPixels(coverage, lit);
      if (shapeCount(on, size) !== 1) continue;
      const seen = blur(coverage, size);
      let cost = Math.hypot(dx, dy) / SAMPLES / 20;
      for (let pixel = 0; pixel < coverage.length; pixel += 1) {
        cost += (seen[pixel] - drawing[pixel]) ** 2 + 0.3 * Math.min(coverage[pixel], 1 - coverage[pixel]);
      }
      options.push({ dx, dy, coverage, on, near: new Set(on.flatMap((pixel) => around(pixel, size))), cost });
    }
  }
  return options.sort((a, b) => a.cost - b.cost).slice(0, 40);
}

/** The cheapest place for each of the five where neighbors don't touch, if there is one. */
function placeAll(choices) {
  const clear = choices.map((here, k) =>
    here.map((option) => choices[(k + 1) % 5].map((next) => !next.on.some((pixel) => option.near.has(pixel)))),
  );
  let best;
  // The arrows go round in a ring, so try each place for the first and walk round to it.
  for (let first = 0; first < choices[0].length; first += 1) {
    let paths = [{ cost: choices[0][first].cost, picks: [first] }];
    for (let k = 1; k < 5; k += 1) {
      const next = [];
      choices[k].forEach((option, j) => {
        const open = paths.filter((path) => clear[k - 1][path.picks[k - 1]][j] && (k < 4 || clear[4][j][first]));
        const cheapest = open.reduce((min, path) => (!min || path.cost < min.cost ? path : min), undefined);
        if (cheapest) next.push({ cost: cheapest.cost + option.cost, picks: [...cheapest.picks, j] });
      });
      paths = next;
    }
    for (const path of paths) if (!best || path.cost < best.cost) best = path;
  }
  return best?.picks.map((pick, k) => choices[k][pick]);
}

/** The logo fitted to `size` px: a tab icon's image, or the app's at one scale. */
async function fittedImage(size) {
  const { arrowPath, gap, lit } = fitting(size);
  const width = size * SAMPLES;
  const layers = await Promise.all(
    LOGO_TURNS.map(async (turn, k) => {
      const [shape, above, drawing, colors] = await Promise.all([
        samples(size, whiteArrow(turn, arrowPath)),
        // The arrow before it lies over it, with the gap round its edge.
        samples(size, whiteArrow(LOGO_TURNS.at(k - 1), arrowPath, (gap * 100) / size)),
        samples(size, whiteArrow(turn, LOGO_ARROW_PATH)),
        drawn(100, parts(arrowPath) + arrow(turn), width).ensureAlpha().raw().toBuffer(),
      ]);
      return {
        values: shape.map((value, sample) => value * (1 - above[sample])),
        drawing: blur(moved(sums(drawing, width), size, 0, 0), size),
        colors,
      };
    }),
  );
  const picks = placeAll(layers.map((layer) => places(layer, size, lit)));
  if (!picks) throw new Error(`No way to keep the arrows apart at ${size} px`);

  // Each arrow gives a pixel the average color of what it covers there.
  const coverage = new Float64Array(size * size);
  const color = new Float64Array(size * size * 3);
  picks.forEach((pick, k) => {
    const { values, colors } = layers[k];
    for (const pixel of litPixels(pick.coverage, Number.MIN_VALUE)) {
      const [left, top] = [(pixel % size) * SAMPLES - pick.dx, Math.floor(pixel / size) * SAMPLES - pick.dy];
      const sum = [0, 0, 0];
      let weight = 0;
      for (let y = Math.max(0, top); y < Math.min(width, top + SAMPLES); y += 1) {
        for (let x = Math.max(0, left); x < Math.min(width, left + SAMPLES); x += 1) {
          const sample = y * width + x;
          weight += values[sample];
          for (let channel = 0; channel < 3; channel += 1) sum[channel] += values[sample] * colors[sample * 4 + channel];
        }
      }
      coverage[pixel] += pick.coverage[pixel];
      for (let channel = 0; channel < 3; channel += 1) color[pixel * 3 + channel] += (pick.coverage[pixel] * sum[channel]) / weight;
    }
  });
  const shapes = shapeCount(litPixels(coverage, lit), size);
  if (shapes !== 5) throw new Error(`${shapes} shapes at ${size} px, not five arrows`);

  const rgba = Buffer.alloc(size * size * 4);
  for (const pixel of litPixels(coverage, Number.MIN_VALUE)) {
    for (let channel = 0; channel < 3; channel += 1) rgba[pixel * 4 + channel] = Math.round(color[pixel * 3 + channel] / coverage[pixel]);
    rgba[pixel * 4 + 3] = Math.round(255 * Math.min(1, coverage[pixel]));
  }
  return png(sharp(rgba, { raw: { width: size, height: size, channels: 4 } }));
}

const fitted = new Map();
for (const size of [...new Set([...TAB_SIZES, ...APP_PIXELS])]) fitted.set(size, await fittedImage(size));

const outputs = [
  // The manifest's icons. When one changes, all need the next number, here and in src/app/manifest.ts, which says why.
  ["public/icons/icon-16-v3.png", fitted.get(16)],
  ["public/icons/icon-32-v3.png", fitted.get(32)],
  ["public/icons/icon-192-v3.png", await png(drawn(72, rounded, 192))],
  ["public/icons/icon-512-v3.png", await png(drawn(72, rounded, 512))],
  ["public/icons/maskable-512-v3.png", await png(drawn(72, maskable, 512).removeAlpha())],
  ["public/icons/apple-touch-icon.png", await png(drawn(72, square, 180).removeAlpha())],
  // Push notifications' icon and badge, for public/sw.js. Status bar icons are 24 dp,
  // and Chrome scales badges to at most 96 px (24 dp at 4x).
  ["public/icons/icon-192.png", await png(drawn(72, rounded, 192))],
  ["public/icons/badge-96.png", await png(drawn(100, badge, 96))],
  // The app logo for Google's sign-in Branding page (#358): square, 120 x 120, under 1 MB.
  ["public/icons/logo-120.png", await png(drawn(100, logo, 120))],
  // Next.js links app/favicon.ico from every page. (The sign-in redirect in
  // src/proxy.ts skips /favicon.ico, so it loads when signed out.)
  ["src/app/favicon.ico", ico(TAB_SIZES.map((size) => ({ size, data: fitted.get(size) })))],
  // LogoMark's images: each size at each scale under 2x, then the drawing.
  ...APP_PIXELS.map((size) => [`public/icons/logo-${size}.png`, fitted.get(size)]),
  ["public/icons/logo.svg", `${svg(100, logo)}\n`],
];

await mkdir(path.join(root, "public", "icons"), { recursive: true });
for (const [file, data] of outputs) {
  await writeFile(path.join(root, file), data);
  console.log(file);
}
