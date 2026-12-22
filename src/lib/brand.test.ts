import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
// sharp comes with Next.js, like in scripts/generate-app-icons.mjs.
import sharp from "sharp";
import manifest from "../app/manifest";
import { LOGO_SCALES, LOGO_SIZES, LogoMark } from "../components/brand/logo-mark";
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

test("the app's logo is an image made for each display scale: fitted under 2x, the drawing from 2x up", () => {
  for (const size of LOGO_SIZES) {
    const html = renderToStaticMarkup(createElement(LogoMark, { size }));
    // HTML ignores the case of attribute names, and React writes srcSet.
    const [fitted, drawing] = [...html.matchAll(/<img\b[^>]*>/g)].map(([tag]) =>
      Object.fromEntries(Object.entries(attributes(tag)).map(([name, value]) => [name.toLowerCase(), value])),
    );
    assert.ok(fitted && drawing, html);
    assert.deepEqual(
      { src: fitted.src, srcset: fitted.srcset, width: fitted.width, height: fitted.height, alt: fitted.alt },
      {
        src: `/icons/logo-${size}.png`,
        srcset: [1, 1.25, 1.5, 1.75].map((scale) => `/icons/logo-${size * scale}.png ${scale}x`).concat("/icons/logo.svg 2x").join(", "),
        width: `${size}`,
        height: `${size}`,
        alt: "",
      },
    );
    // At another text size the logo is a size no image is made for: it's the drawing then, loaded only if shown.
    assert.deepEqual({ src: drawing.src, alt: drawing.alt, loading: drawing.loading }, { src: "/icons/logo.svg", alt: "", loading: "lazy" });
    assert.match(fitted.class, /(^| )text-scaled:hidden( |$)/);
    assert.match(drawing.class, /(^| )hidden( |$)/);
    assert.match(drawing.class, /(^| )text-scaled:block( |$)/);
  }
});

test("each of the app's logo images under 2x is its size in pixels and shows the hub and the five arrows apart", async () => {
  for (const size of LOGO_SIZES) {
    for (const scale of LOGO_SCALES) {
      const file = `public/icons/logo-${size * scale}.png`;
      const image = read(file);
      assert.equal(pngSize(image), `${size * scale}x${size * scale}`, file);
      assert.equal(await whiteShapes(image), 6, file);
    }
  }
});

test("logo.svg, the app's logo from 2x up, draws five turned arrows and the hub, white on a seafoam tile", () => {
  const svg = read("public/icons/logo.svg").toString("utf8");
  assert.equal(attributes(svg.match(/<svg\b[^>]*>/)?.[0]).viewBox, "0 0 48 48");
  const tile = attributes(svg.match(/<rect\b[^>]*>/)?.[0]);
  assert.deepEqual({ width: tile.width, height: tile.height, rx: tile.rx, fill: tile.fill }, { width: "48", height: "48", rx: "12", fill: BRAND_SEAFOAM });
  const group = attributes(svg.match(/<g\b[^>]*>/)?.[0]);
  assert.deepEqual({ transform: group.transform, fill: group.fill }, { transform: LOGO_TILE_TRANSFORM, fill: LOGO_INK });
  const paths = [...svg.matchAll(/<path\b[^>]*>/g)].map(([tag]) => attributes(tag)).map((path) => `${path.transform ?? ""} ${path.d}`);
  const arrows = LOGO_TURNS.map((turn) => `rotate(${turn} 50 50) ${LOGO_ARROW_PATH}`);
  assert.deepEqual(paths.sort(), [...arrows, ` ${LOGO_HUB_PATH}`].sort());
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
