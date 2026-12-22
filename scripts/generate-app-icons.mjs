// Draws the app's icons from the AI Multi logo (#716): the installable app's
// icons in public/icons, the browser tab's src/app/favicon.ico, and the logo the
// app shows (LogoMark), public/icons/logo-*.png and logo.svg.
// Run `node scripts/generate-app-icons.mjs` after changing the artwork; the
// files are committed. sharp comes with Next.js.
//
// The arrow, the hub, the turns and the colors are the logo's from
// src/lib/brand.ts, copied because a script can't import TypeScript;
// src/lib/brand.test.ts checks that they still match.
//
// Small sizes (#732). Scaled down to 16 to 84 pixels, the drawing falls between
// pixels: its edges go soft and the hub runs into the arrows. Icon designers
// draw each small size on its own pixel grid, as fonts are hinted, and ship an
// image for each, so the screen shows one pixel for pixel. This script does the
// same from the one drawing (FITS below). For each size the
// hub is snapped to whole pixels with a ring of seafoam cleared round it, thin
// strokes get a fraction of a pixel thicker, and each arrow moves by less than
// half a pixel to where it looks most like the drawing seen at that size
// (compared after a slight blur, as the eye sees it) with the fewest half-lit
// pixels, in one piece and touching neither its neighbours nor the hub. A
// contrast curve then firms up the edges.
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";

const root = process.cwd();
const seafoam = "#3ea590";
const ink = "#ffffff";
const arrow =
  "M39.80 30.06L30.98 30.06A27.06 27.06 0 0 0 11.52 38.32L9.54 31.45L4.17 53.90L24.94 46.32L18.01 44.59A18.04 18.04 0 0 1 30.98 39.08L40.92 39.08A14.20 14.20 0 0 1 45.62 36.49Z";
const hub = "M39 50A11 11 0 1 0 61 50A11 11 0 1 0 39 50Z";
const turns = [0, 72, 144, 216, 288];
// The logo's 100 x 100 grid on the 48 x 48 tile, as LogoMark draws it.
const onTile = "translate(24 24) scale(0.3877) translate(-50 -50)";

/** The five arrows and the hub, at the tile's size times `scale`, around the middle. */
function logo(scale = 1) {
  const arrows = turns.map((turn) => `<path transform="rotate(${turn} 50 50)" d="${arrow}" />`).join("");
  const drawing = `<g transform="${onTile}" fill="${ink}">${arrows}<path d="${hub}" /></g>`;
  return scale === 1 ? drawing : `<g transform="translate(24 24) scale(${scale}) translate(-24 -24)">${drawing}</g>`;
}

const svg = (body) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48">${body}</svg>`;

// The rounded tile, as the app draws it (src/components/brand/logo-mark.tsx).
const rounded = svg(`<rect width="48" height="48" rx="12" fill="${seafoam}" />${logo()}`);
// Maskable icons are cropped to a shape of the platform's choosing and must keep
// everything inside the central circle (80% of the width). The heads reach 37%
// of the width from the middle on the tile; at 0.8 they reach 30%.
const maskable = svg(`<rect width="48" height="48" fill="${seafoam}" />${logo(0.8)}`);
// iOS rounds the corners itself and shows transparency as black.
const square = svg(`<rect width="48" height="48" fill="${seafoam}" />${logo()}`);
// Push notifications' badge (#401). Android keeps only its alpha channel, so a tile
// would show as a blank square: it's the white logo alone, filling the 24 dp icon.
const badge = svg(logo(1.3));

const png = (source, size) => sharp(Buffer.from(source)).resize(size, size).png({ compressionLevel: 9 }).toBuffer();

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

// Each small size, in its own pixels: the hub's radius, the ring cleared round
// it, and how much thicker the strokes get. The hub stays close to the
// drawing's, its edge on a pixel's edge where that's close enough, and the ring
// ends on a pixel's edge, so a full pixel of seafoam parts the hub from the
// arrows. (The middle is a pixel's corner at even sizes, a pixel's middle at odd
// ones.) At 16 px the hub is a 2 x 2 block in a one-pixel ring. Chosen by eye
// against the drawing.
const FITS = {
  16: { hub: 1, ring: 1, thicken: 0.2, block: true },
  20: { hub: 2, ring: 1, thicken: 0.2 },
  24: { hub: 2, ring: 1, thicken: 0.15 },
  28: { hub: 2.5, ring: 1.5, thicken: 0.1 },
  32: { hub: 3, ring: 1, thicken: 0.1 },
  35: { hub: 3.5, ring: 1, thicken: 0 },
  36: { hub: 3, ring: 1, thicken: 0 },
  40: { hub: 3.5, ring: 1.5, thicken: 0 },
  42: { hub: 4, ring: 1, thicken: 0 },
  45: { hub: 4, ring: 1.5, thicken: 0 },
  48: { hub: 4, ring: 1, thicken: 0 },
  49: { hub: 4.5, ring: 1, thicken: 0 },
  54: { hub: 5, ring: 1, thicken: 0 },
  56: { hub: 5, ring: 1, thicken: 0 },
  60: { hub: 5, ring: 1, thicken: 0 },
  63: { hub: 5.5, ring: 1, thicken: 0 },
  64: { hub: 6, ring: 1, thicken: 0 },
  72: { hub: 6.5, ring: 1.5, thicken: 0 },
  84: { hub: 7.5, ring: 1.5, thicken: 0 },
};
// The tab icon: 16 px at each display scale from 100% to 400%. Browsers take
// the image of the exact size when there is one.
const TAB_SIZES = [16, 20, 24, 28, 32, 36, 40, 48, 56, 64];
// The logo in the app: LogoMark's sizes in CSS pixels, and the display scales
// under 2x, each with an image (its srcset). From 2x up it shows logo.svg.
const APP_SIZES = [28, 32, 36, 48];
const APP_SCALES = [1, 1.25, 1.5, 1.75];
const APP_PIXELS = [...new Set(APP_SIZES.flatMap((size) => APP_SCALES.map((scale) => size * scale)))].sort((a, b) => a - b);
// The contrast curve: under 15% coverage goes to none, over 85% to full.
const CURVE = [0.15, 0.85];

const SAMPLES = 8; // Each pixel is measured from 8 x 8 samples.

/** How much of each sample (0 to 1) a white drawing covers, at `size` px. */
async function samples(size, body) {
  const width = size * SAMPLES;
  const source = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${width}" viewBox="0 0 48 48">${body}</svg>`;
  const alpha = await sharp(Buffer.from(source)).ensureAlpha().extractChannel(3).raw().toBuffer();
  return Float32Array.from(alpha, (value) => value / 255);
}
const onGrid = (body) => `<g transform="${onTile}" fill="${ink}">${body}</g>`;

/** Each pixel's coverage, from its samples. */
function pixels(values, size) {
  const width = size * SAMPLES;
  const coverage = new Float64Array(size * size);
  for (let y = 0; y < width; y += 1) {
    const row = Math.floor(y / SAMPLES) * size;
    for (let x = 0; x < width; x += 1) coverage[row + Math.floor(x / SAMPLES)] += values[y * width + x];
  }
  return coverage.map((value) => value / SAMPLES ** 2);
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

/** Each pixel's coverage with the drawing moved by (dx, dy) samples, under a knockout that stays put. */
function moved({ values, table, knock, near }, size, dx, dy) {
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
  // The ring stays round the hub while the arrow moves: count those pixels sample by sample.
  for (const pixel of near) {
    const [x, y] = [pixel % size, Math.floor(pixel / size)];
    let sum = 0;
    for (let sy = y * SAMPLES; sy < (y + 1) * SAMPLES; sy += 1) {
      for (let sx = x * SAMPLES; sx < (x + 1) * SAMPLES; sx += 1) {
        const [fromX, fromY] = [sx - dx, sy - dy];
        if (fromX < 0 || fromY < 0 || fromX >= width || fromY >= width) continue;
        sum += values[fromY * width + fromX] * (1 - knock[sy * width + sx]);
      }
    }
    coverage[pixel] = sum / SAMPLES ** 2;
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

const lit = (coverage) => Uint8Array.from(coverage, (value) => (value >= 0.5 ? 1 : 0));

/** The lit pixels and every pixel touching them, corners included. */
function grow(mask, size) {
  const grown = new Uint8Array(size * size);
  for (let pixel = 0; pixel < mask.length; pixel += 1) {
    if (!mask[pixel]) continue;
    const [x, y] = [pixel % size, Math.floor(pixel / size)];
    for (let ny = Math.max(0, y - 1); ny <= Math.min(size - 1, y + 1); ny += 1) {
      for (let nx = Math.max(0, x - 1); nx <= Math.min(size - 1, x + 1); nx += 1) grown[ny * size + nx] = 1;
    }
  }
  return grown;
}
/** Whether any of these lit pixels is in `grown`. */
const touch = (litPixels, grown) => litPixels.some((pixel) => grown[pixel]);
const litPixels = (mask) => mask.reduce((list, value, pixel) => (value ? [...list, pixel] : list), []);

/** How many separate lit shapes there are, pixels touching at corners counting as one. */
function shapeCount(mask, size) {
  const seen = new Uint8Array(size * size);
  let count = 0;
  for (let start = 0; start < mask.length; start += 1) {
    if (!mask[start] || seen[start]) continue;
    count += 1;
    const stack = [start];
    seen[start] = 1;
    while (stack.length) {
      const pixel = stack.pop();
      const [x, y] = [pixel % size, Math.floor(pixel / size)];
      for (let ny = Math.max(0, y - 1); ny <= Math.min(size - 1, y + 1); ny += 1) {
        for (let nx = Math.max(0, x - 1); nx <= Math.min(size - 1, x + 1); nx += 1) {
          const next = ny * size + nx;
          if (mask[next] && !seen[next]) {
            seen[next] = 1;
            stack.push(next);
          }
        }
      }
    }
  }
  return count;
}

/** The logo fitted to `size` px: each pixel's coverage. */
async function fit(size) {
  const { hub: hubRadius, ring, thicken, block } = FITS[size];
  const [low, high] = CURVE;
  const contrast = (coverage) => coverage.map((value) => Math.min(1, Math.max(0, (value - low) / (high - low))));
  const unit = (size * 0.3877) / 48; // pixels per unit of the logo's grid
  const units = (px) => (px / unit).toFixed(4);
  const middle = size / 2;
  // How far a pixel's middle is from the logo's, along x or y, in pixels.
  const away = (pixel) => Math.max(Math.abs((pixel % size) + 0.5 - middle), Math.abs(Math.floor(pixel / size) + 0.5 - middle));
  const knock = block ? undefined : await samples(size, onGrid(`<circle cx="50" cy="50" r="${units(hubRadius + ring)}" />`));
  const near = [];
  if (knock) pixels(knock, size).forEach((value, pixel) => value > 0 && near.push(pixel));
  const hubCoverage = block
    ? Float64Array.from({ length: size * size }, (_, pixel) => (away(pixel) < hubRadius ? 1 : 0))
    : contrast(pixels(await samples(size, onGrid(`<circle cx="50" cy="50" r="${units(hubRadius)}" />`)), size));
  const keepOff = grow(lit(hubCoverage), size);
  const stroke = thicken ? ` stroke="${ink}" stroke-width="${units(thicken)}"` : "";
  const reach = SAMPLES / 2; // half a pixel
  const choices = [];
  for (const turn of turns) {
    const values = await samples(size, onGrid(`<path transform="rotate(${turn} 50 50)" d="${arrow}"${stroke} />`));
    const shape = { values, table: sums(values, size * SAMPLES), knock, near };
    const drawing = blur(pixels(await samples(size, onGrid(`<path transform="rotate(${turn} 50 50)" d="${arrow}" />`)), size), size);
    const options = [];
    for (let dy = -reach; dy <= reach; dy += 1) {
      for (let dx = -reach; dx <= reach; dx += 1) {
        let coverage = contrast(moved(shape, size, dx, dy));
        if (block) coverage = coverage.map((value, pixel) => (away(pixel) < hubRadius + ring ? 0 : value));
        const mask = lit(coverage);
        const on = litPixels(mask);
        if (shapeCount(mask, size) !== 1 || touch(on, keepOff)) continue;
        const seen = blur(coverage, size);
        let cost = Math.hypot(dx, dy) / SAMPLES / 20;
        for (let pixel = 0; pixel < coverage.length; pixel += 1) {
          cost += (seen[pixel] - drawing[pixel]) ** 2 + 0.3 * Math.min(coverage[pixel], 1 - coverage[pixel]);
        }
        options.push({ dx, dy, coverage, on, grown: grow(mask, size), cost });
      }
    }
    if (!options.length) throw new Error(`No way to fit arrow ${turn} at ${size} px`);
    choices.push(options.sort((a, b) => a.cost - b.cost).slice(0, 40));
  }
  // The cheapest moves for all five where neighbours don't touch. The arrows go
  // round in a ring, so try each choice for the first and walk round to it.
  const apartTable = choices.map((here, k) => here.map((option) => choices[(k + 1) % 5].map((next) => !touch(next.on, option.grown))));
  const apart = (k, i, j) => apartTable[k][i][j];
  let best;
  for (let first = 0; first < choices[0].length; first += 1) {
    let paths = [{ cost: choices[0][first].cost, picks: [first] }];
    for (let k = 1; k < 5; k += 1) {
      const next = [];
      choices[k].forEach((option, j) => {
        const open = paths.filter((path) => apart(k - 1, path.picks[k - 1], j) && (k < 4 || apart(4, j, first)));
        const cheapest = open.reduce((min, path) => (!min || path.cost < min.cost ? path : min), undefined);
        if (cheapest) next.push({ cost: cheapest.cost + option.cost, picks: [...cheapest.picks, j] });
      });
      paths = next;
    }
    for (const path of paths) if (!best || path.cost < best.cost) best = path;
  }
  if (!best) throw new Error(`No way to keep the arrows apart at ${size} px`);
  const picks = best.picks.map((pick, k) => choices[k][pick]);
  const coverage = Float64Array.from(hubCoverage);
  for (const pick of picks) pick.coverage.forEach((value, pixel) => (coverage[pixel] = Math.max(coverage[pixel], value)));
  const shapes = shapeCount(lit(coverage), size);
  if (shapes !== 6) throw new Error(`${shapes} shapes at ${size} px, not the hub and five arrows`);
  return coverage;
}

/** The seafoam tile with the logo in white, fitted to `size` px: a tab icon's image, or the app's at one scale. */
async function fittedImage(size) {
  const coverage = await fit(size);
  const tile = pixels(await samples(size, `<rect width="48" height="48" rx="12" fill="${ink}" />`), size);
  const color = [1, 3, 5].map((start) => parseInt(seafoam.slice(start, start + 2), 16));
  const rgba = Buffer.alloc(size * size * 4);
  for (let pixel = 0; pixel < size * size; pixel += 1) {
    color.forEach((channel, index) => (rgba[pixel * 4 + index] = Math.round(channel + (255 - channel) * coverage[pixel])));
    rgba[pixel * 4 + 3] = Math.round(255 * tile[pixel]);
  }
  return sharp(rgba, { raw: { width: size, height: size, channels: 4 } }).png({ compressionLevel: 9 }).toBuffer();
}

const fitted = new Map();
for (const size of [...new Set([...TAB_SIZES, ...APP_PIXELS])]) fitted.set(size, await fittedImage(size));

const outputs = [
  ["public/icons/icon-192.png", await png(rounded, 192)],
  ["public/icons/icon-512.png", await png(rounded, 512)],
  ["public/icons/maskable-512.png", await png(maskable, 512)],
  ["public/icons/apple-touch-icon.png", await png(square, 180)],
  // The app logo for Google's sign-in Branding page (#358): square, 120 x 120, under 1 MB.
  ["public/icons/logo-120.png", await png(square, 120)],
  // Status bar icons are 24 dp, and Chrome scales badges to at most 96 px (24 dp at 4x).
  ["public/icons/badge-96.png", await png(badge, 96)],
  // Next.js links app/favicon.ico from every page. (The sign-in redirect in
  // src/proxy.ts skips /favicon.ico, so it loads when signed out.)
  ["src/app/favicon.ico", ico(TAB_SIZES.map((size) => ({ size, data: fitted.get(size) })))],
  // LogoMark's images: each size at each scale under 2x, then the drawing.
  ...APP_PIXELS.map((size) => [`public/icons/logo-${size}.png`, fitted.get(size)]),
  ["public/icons/logo.svg", `${rounded}\n`],
];

await mkdir(path.join(root, "public", "icons"), { recursive: true });
for (const [file, data] of outputs) {
  await writeFile(path.join(root, file), data);
  console.log(file);
}
