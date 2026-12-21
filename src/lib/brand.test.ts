import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
// sharp comes with Next.js, like in scripts/generate-app-icons.mjs.
import sharp from "sharp";
import manifest from "../app/manifest";
import fits from "../components/brand/logo-fits.json";
import { LogoMark, type LogoSize } from "../components/brand/logo-mark";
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

/** The images in favicon.ico, each with its size. */
function faviconImages() {
  const ico = read("src/app/favicon.ico");
  assert.equal(ico.readUInt16LE(2), 1, "an icon file");
  return Array.from({ length: ico.readUInt16LE(4) }, (_, index) => {
    const entry = 6 + 16 * index;
    const image = ico.subarray(ico.readUInt32LE(entry + 12), ico.readUInt32LE(entry + 12) + ico.readUInt32LE(entry + 8));
    assert.equal(pngSize(image), `${ico.readUInt8(entry)}x${ico.readUInt8(entry + 1)}`);
    return { size: ico.readUInt8(entry), image };
  });
}

/**
 * How many separate white shapes an image of the logo shows, counting pixels at
 * least half white and pixels that touch at a corner as one: 6 when the hub and
 * the five arrows stand apart.
 */
async function whiteShapes(image: Buffer) {
  const { data, info } = await sharp(image).flatten({ background: BRAND_SEAFOAM }).raw().toBuffer({ resolveWithObject: true });
  const red = parseInt(BRAND_SEAFOAM.slice(1, 3), 16);
  const { width, height, channels } = info;
  const white = Array.from({ length: width * height }, (_, pixel) => (data[pixel * channels] - red) / (255 - red) >= 0.5);
  const seen = new Set<number>();
  let count = 0;
  for (let start = 0; start < white.length; start += 1) {
    if (!white[start] || seen.has(start)) continue;
    count += 1;
    const stack = [start];
    seen.add(start);
    while (stack.length) {
      const pixel = stack.pop()!;
      const [x, y] = [pixel % width, Math.floor(pixel / width)];
      for (let ny = Math.max(0, y - 1); ny <= Math.min(height - 1, y + 1); ny += 1) {
        for (let nx = Math.max(0, x - 1); nx <= Math.min(width - 1, x + 1); nx += 1) {
          const next = ny * width + nx;
          if (white[next] && !seen.has(next)) {
            seen.add(next);
            stack.push(next);
          }
        }
      }
    }
  }
  return count;
}

test("favicon.ico holds a PNG for each tab size: 16 px at every display scale from 100% to 400%", () => {
  assert.deepEqual(
    faviconImages().map(({ size }) => size),
    [16, 20, 24, 28, 32, 36, 40, 48, 56, 64],
  );
});

test("each tab size shows the hub and the five arrows apart, which the drawing scaled down doesn't", async () => {
  for (const { size, image } of faviconImages()) assert.equal(await whiteShapes(image), 6, `${size} px`);
});

/** The attributes of a tag, in whatever order a renderer writes them. */
const attributes = (tag = ""): Record<string, string> =>
  Object.fromEntries([...tag.matchAll(/([\w-]+)="([^"]*)"/g)].map(([, name, value]) => [name, value]));

/** LogoMark's tile and its two drawings: `fitted` under 2x, `drawing` from 2x up. */
function logoMark(size: LogoSize) {
  const svg = renderToStaticMarkup(createElement(LogoMark, { size }));
  const tile = svg.match(/<rect\b[^>]*?(?:\/>|><\/rect>)/)?.[0] ?? "";
  const groups = [...svg.matchAll(/<g\b([^>]*)>([\s\S]*?)<\/g>/g)].map(([group, tag, body]) => ({ group, tag: attributes(tag), body }));
  const fitted = groups.find(({ tag }) => tag.class === "[@media(min-resolution:2dppx)]:hidden");
  const drawing = groups.find(({ tag }) => tag.class === "hidden [@media(min-resolution:2dppx)]:inline");
  assert.ok(fitted && drawing, svg);
  return { svg, tile, fitted, drawing };
}

const LOGO_SIZES = Object.keys(fits).map(Number) as LogoSize[];

test("from 2x up, the app's logo is the drawing: five turned arrows and the hub, white on a seafoam tile", () => {
  for (const size of LOGO_SIZES) {
    const { tile, drawing } = logoMark(size);
    const { width, height, rx, fill } = attributes(tile);
    assert.deepEqual({ width, height, rx, fill }, { width: "48", height: "48", rx: "12", fill: BRAND_SEAFOAM });
    assert.deepEqual({ transform: drawing.tag.transform, fill: drawing.tag.fill }, { transform: LOGO_TILE_TRANSFORM, fill: LOGO_INK });
    const paths = [...drawing.body.matchAll(/<path\b[^>]*>/g)].map(([tag]) => attributes(tag)).map((path) => `${path.transform ?? ""} ${path.d}`);
    const arrows = LOGO_TURNS.map((turn) => `rotate(${turn} 50 50) ${LOGO_ARROW_PATH}`);
    assert.deepEqual(paths.sort(), [...arrows, ` ${LOGO_HUB_PATH}`].sort());
  }
});

test("under 2x, the app's logo is fitted to its size: arrows moved under half a pixel, the hub and five arrows apart", async () => {
  for (const size of LOGO_SIZES) {
    const { tile, fitted } = logoMark(size);
    const halfPixel = 0.5 / ((size * 0.3877) / 48); // in units of the logo's grid
    const arrows = [...fitted.body.matchAll(/<path\b[^>]*>/g)].map(([tag]) => attributes(tag));
    assert.deepEqual(
      arrows.map((arrow) => arrow.d),
      LOGO_TURNS.map(() => LOGO_ARROW_PATH),
    );
    arrows.forEach((arrow, index) => {
      const [, x, y, turn] = arrow.transform.match(/^translate\((\S+) (\S+)\) rotate\((\d+) 50 50\)$/) ?? [];
      assert.equal(Number(turn), LOGO_TURNS[index]);
      assert.ok(Math.abs(Number(x)) <= halfPixel && Math.abs(Number(y)) <= halfPixel, `${size} px: moved ${x}, ${y}`);
    });
    // Drawn at its size, as a screen at 1x shows it.
    const image = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 48 48">${tile}${fitted.group}</svg>`);
    assert.equal(await whiteShapes(await sharp(image).png().toBuffer()), 6, `${size} px`);
  }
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
