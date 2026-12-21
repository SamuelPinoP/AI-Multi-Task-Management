import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
// sharp comes with Next.js, like in scripts/generate-app-icons.mjs.
import sharp from "sharp";
import manifest from "../app/manifest";
import { LogoMark } from "../components/brand/logo-mark";
import { BRAND_SEAFOAM, LOGO_ARROW_PATH, LOGO_HUB_PATH, LOGO_INK, LOGO_TILE_TRANSFORM, LOGO_TURNS } from "./brand";

const root = process.cwd();
const read = (file: string) => readFileSync(path.join(root, file));
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** Width and height from a PNG's header. */
function pngSize(data: Buffer) {
  assert.ok(data.subarray(0, 8).equals(PNG_SIGNATURE), "not a PNG");
  return `${data.readUInt32BE(16)}x${data.readUInt32BE(20)}`;
}

test("every manifest icon is a PNG of the size it declares", () => {
  const icons = manifest().icons ?? [];
  assert.ok(icons.length >= 3);
  for (const icon of icons) {
    assert.equal(pngSize(read(path.join("public", icon.src))), icon.sizes, icon.src);
  }
  assert.ok(icons.some((icon) => icon.purpose === "maskable"), "a maskable icon for Android");
});

/** The image public/sw.js gives push notifications as their "icon" or "badge". */
function notificationImage(option: "icon" | "badge") {
  const src = read("public/sw.js").toString("utf8").match(new RegExp(`${option}: "(/icons/[^"]+)"`))?.[1];
  assert.ok(src, `public/sw.js sets the notification's ${option}`);
  return read(path.join("public", src));
}

test("push notifications show the app icon, and the white arrows and hub on transparent as their badge", async () => {
  assert.equal(pngSize(notificationImage("icon")), "192x192");
  // Android draws the badge from its alpha channel alone, so the colored tile showed
  // as a plain white square (#401). Chrome scales badges to at most 96 px.
  const badge = notificationImage("badge");
  assert.equal(pngSize(badge), "96x96");
  const { data } = await sharp(badge).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  let visible = 0;
  for (let index = 0; index < data.length; index += 4) {
    if (data[index + 3] === 0) continue;
    visible += 1;
    assert.equal(Math.min(data[index], data[index + 1], data[index + 2]), 255, "every visible pixel is white");
  }
  // The logo covers about a third of the square; a tile would cover nearly all of it.
  const share = visible / (96 * 96);
  assert.ok(share > 0.2 && share < 0.6, `${Math.round(share * 100)}% of the badge is visible`);
});

test("the Apple touch icon is 180 x 180", () => {
  assert.equal(pngSize(read("public/icons/apple-touch-icon.png")), "180x180");
});

test("favicon.ico holds 16, 32 and 48 px PNGs", () => {
  const ico = read("src/app/favicon.ico");
  assert.equal(ico.readUInt16LE(2), 1, "an icon file");
  const count = ico.readUInt16LE(4);
  const sizes = Array.from({ length: count }, (_, index) => {
    const entry = 6 + 16 * index;
    const image = ico.subarray(ico.readUInt32LE(entry + 12), ico.readUInt32LE(entry + 12) + ico.readUInt32LE(entry + 8));
    assert.equal(pngSize(image), `${ico.readUInt8(entry)}x${ico.readUInt8(entry + 1)}`);
    return ico.readUInt8(entry);
  });
  assert.deepEqual(sizes, [16, 32, 48]);
});

/** The tile, the logo's group and its paths, in whatever order a renderer writes their attributes. */
function shapes(svg: string) {
  const attributes = (tag = "") => Object.fromEntries([...tag.matchAll(/([\w-]+)="([^"]*)"/g)].map(([, name, value]) => [name, value]));
  const { width, height, rx, fill } = attributes(svg.match(/<rect\b[^>]*>/)?.[0]);
  const group = attributes(svg.match(/<g\b[^>]*>/)?.[0]);
  const paths = [...svg.matchAll(/<path\b[^>]*>/g)].map(([tag]) => attributes(tag)).map((path) => `${path.transform ?? ""} ${path.d}`);
  return { tile: { width, height, rx, fill }, logo: { transform: group.transform, fill: group.fill }, paths: paths.sort() };
}

test("the app and the generated icon.svg draw the same logo: five turned arrows and the hub, white on a seafoam tile", () => {
  const app = shapes(renderToStaticMarkup(createElement(LogoMark)));
  assert.deepEqual(app.tile, { width: "48", height: "48", rx: "12", fill: BRAND_SEAFOAM });
  assert.deepEqual(app.logo, { transform: LOGO_TILE_TRANSFORM, fill: LOGO_INK });
  const arrows = LOGO_TURNS.map((turn) => `rotate(${turn} 50 50) ${LOGO_ARROW_PATH}`);
  assert.deepEqual(app.paths, [...arrows, ` ${LOGO_HUB_PATH}`].sort());
  assert.deepEqual(shapes(read("public/icons/icon.svg").toString("utf8")), app);
});

test("generate-app-icons.mjs draws the arrow, hub, turns, colors and size of brand.ts", () => {
  const script = read("scripts/generate-app-icons.mjs").toString("utf8");
  const values = {
    arrow: LOGO_ARROW_PATH,
    hub: LOGO_HUB_PATH,
    turns: `[${LOGO_TURNS.join(", ")}]`,
    seafoam: `"${BRAND_SEAFOAM}"`,
    ink: `"${LOGO_INK}"`,
    "tile transform": LOGO_TILE_TRANSFORM,
  };
  for (const [name, value] of Object.entries(values)) assert.ok(script.includes(value), `the script's ${name}`);
});

test("white on the seafoam keeps 3:1, the contrast WCAG asks of icons", () => {
  const luminance = (hex: string) => {
    const [r, g, b] = [1, 3, 5]
      .map((start) => parseInt(hex.slice(start, start + 2), 16) / 255)
      .map((channel) => (channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const ratio = (luminance(LOGO_INK) + 0.05) / (luminance(BRAND_SEAFOAM) + 0.05);
  assert.ok(ratio >= 3, `${ratio.toFixed(2)}:1`);
});

test("the maskable icon is opaque, and its logo stays inside the safe zone: a circle of 40% of its size", async () => {
  const icon = sharp(read("public/icons/maskable-512.png"));
  assert.ok((await icon.stats()).isOpaque, "no transparent corners for a launcher to show");
  const { data, info } = await icon.removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const seafoam = [1, 3, 5].map((start) => parseInt(BRAND_SEAFOAM.slice(start, start + 2), 16));
  let farthest = 0;
  for (let y = 0; y < info.height; y += 1) {
    for (let x = 0; x < info.width; x += 1) {
      const pixel = (y * info.width + x) * info.channels;
      const differs = seafoam.some((channel, index) => Math.abs(data[pixel + index] - channel) > 4);
      if (differs) farthest = Math.max(farthest, Math.hypot(x + 0.5 - info.width / 2, y + 0.5 - info.height / 2));
    }
  }
  assert.ok(farthest > 0.25 * info.width, `the logo reaches ${Math.round(farthest)} px from the middle`);
  assert.ok(farthest <= 0.4 * info.width, `the logo reaches ${Math.round(farthest)} px from the middle`);
});
