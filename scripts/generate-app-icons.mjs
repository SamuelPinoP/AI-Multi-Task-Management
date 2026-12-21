// Draws the app's icons from the AI Multi logo (#716): the installable app's
// icons and the browser tab's icon.svg in public/icons (linked from
// src/app/layout.tsx), and src/app/favicon.ico for browsers without SVG icons.
// Run `node scripts/generate-app-icons.mjs` after changing the artwork; the
// files are committed. sharp comes with Next.js.
//
// The arrow, the hub, the turns and the colors are the logo's from
// src/lib/brand.ts, copied because a script can't import TypeScript;
// src/lib/brand.test.ts checks that they still match.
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

// A size makes sharp draw the SVG at the size it's asked for, not at 48 px and then enlarge it.
const svg = (body, size) =>
  `<svg xmlns="http://www.w3.org/2000/svg"${size ? ` width="${size}" height="${size}"` : ""} viewBox="0 0 48 48">${body}</svg>`;

// The rounded tile, as the app draws it (src/components/brand/logo-mark.tsx).
const rounded = (size) => svg(`<rect width="48" height="48" rx="12" fill="${seafoam}" />${logo()}`, size);
// Maskable icons are cropped to a shape of the platform's choosing and must keep
// everything inside the central circle (80% of the width). The heads reach 37%
// of the width from the middle on the tile; at 0.8 they reach 30%.
const maskable = (size) => svg(`<rect width="48" height="48" fill="${seafoam}" />${logo(0.8)}`, size);
// iOS rounds the corners itself and shows transparency as black.
const square = (size) => svg(`<rect width="48" height="48" fill="${seafoam}" />${logo()}`, size);
// Push notifications' badge (#401). Android keeps only its alpha channel, so a tile
// would show as a blank square: it's the white logo alone, filling the 24 dp icon.
const badge = (size) => svg(logo(1.3), size);

const png = (draw, size) => sharp(Buffer.from(draw(size))).resize(size, size).png({ compressionLevel: 9 }).toBuffer();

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

const outputs = [
  ["public/icons/icon.svg", `${rounded()}\n`],
  ["public/icons/icon-192.png", await png(rounded, 192)],
  ["public/icons/icon-512.png", await png(rounded, 512)],
  ["public/icons/maskable-512.png", await png(maskable, 512)],
  ["public/icons/apple-touch-icon.png", await png(square, 180)],
  // The app logo for Google's sign-in Branding page (#358): square, 120 x 120, under 1 MB.
  ["public/icons/logo-120.png", await png(square, 120)],
  // Status bar icons are 24 dp, and Chrome scales badges to at most 96 px (24 dp at 4x).
  ["public/icons/badge-96.png", await png(badge, 96)],
  // Next.js links app/favicon.ico from every page. (The sign-in redirect in
  // src/proxy.ts skips /favicon.ico and /icons/, so both load when signed out.)
  ["src/app/favicon.ico", ico(await Promise.all([16, 32, 48].map(async (size) => ({ size, data: await png(rounded, size) }))))],
];

await mkdir(path.join(root, "public", "icons"), { recursive: true });
for (const [file, data] of outputs) {
  await writeFile(path.join(root, file), data);
  console.log(file);
}
