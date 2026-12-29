import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
// sharp comes with Next.js, like in scripts/generate-app-icons.mjs.
import sharp from "sharp";
import manifest from "../app/manifest";
import { LOGO_SCALES, LOGO_SIZES, LogoMark } from "../components/brand/logo-mark";
import * as brand from "./brand";
import {
  LOGO_ARROW_PATH,
  LOGO_COLOR,
  LOGO_GROUND,
  LOGO_HEAD,
  LOGO_LIGHT,
  LOGO_ONE_COLOR_PATH,
  LOGO_SHADOW,
  LOGO_SMALL_ARROW_PATH,
  LOGO_TURNS,
  type LogoStop,
} from "./brand";

const root = process.cwd();
const read = (file: string) => readFileSync(path.join(root, file));
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** Width and height from a PNG's header. */
function pngSize(data: Buffer) {
  assert.ok(data.subarray(0, 8).equals(PNG_SIGNATURE), "not a PNG");
  return `${data.readUInt32BE(16)}x${data.readUInt32BE(20)}`;
}

/** A square image's pixels, each as red, green, blue and alpha. */
async function pixels(image: Buffer) {
  const { data, info } = await sharp(image).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return { data, width: info.width };
}

/** A drawing on the logo's grid in a square image, where the grid spans this share of its width, in the middle. */
function drawn(body: string, width: number, share = 1) {
  const side = 100 / share;
  const box = [50 - side / 2, 50 - side / 2, side, side].join(" ");
  return pixels(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${width}" viewBox="${box}">${body}</svg>`));
}
const logoSvg = read("public/icons/logo.svg").toString("utf8");
/** The drawing in logo.svg, which a test below compares with brand.ts part by part. */
const logo = logoSvg.slice(logoSvg.indexOf(">") + 1, logoSvg.lastIndexOf("</svg>"));

/** The manifest's icon of this size and purpose. */
function manifestIcon(sizes: string, purpose: "any" | "maskable") {
  const icon = manifest().icons?.find((each) => each.sizes === sizes && each.purpose === purpose);
  assert.ok(icon, `the manifest has a ${purpose} icon of ${sizes}`);
  return path.join("public", icon.src);
}

test("every manifest icon is a PNG of the size it declares", () => {
  const icons = manifest().icons ?? [];
  assert.ok(icons.length >= 3);
  for (const icon of icons) {
    assert.equal(pngSize(read(path.join("public", icon.src))), icon.sizes, icon.src);
  }
  assert.ok(icons.some((icon) => icon.purpose === "maskable"), "a maskable icon for Android");
});

/**
 * The number in the addresses of the manifest's icons, and a fingerprint of their pictures.
 * Never change one without the other.
 */
const MANIFEST_ICONS = "v3 3cf519783fa59ba3";

test("when an icon of the manifest changes, all of them get the next number, or installed copies keep the old ones", async () => {
  // Chrome on a computer keeps copies of an installed app's icons, and looks for new ones only
  // when the address of the largest changes: "Open in app" went on showing a logo that had
  // been replaced (SamuelPinoP/Multi#889).
  const icons = manifest().icons ?? [];
  const numbers = [...new Set(icons.map(({ src }) => src.match(/-(v\d+)\.png$/)?.[1]))];
  assert.equal(numbers.length, 1, `one number for all of ${icons.map(({ src }) => src).join(", ")}`);
  const pictures = createHash("sha256");
  for (const { src } of icons) pictures.update((await pixels(read(path.join("public", src)))).data);
  assert.equal(`${numbers[0]} ${pictures.digest("hex").slice(0, 16)}`, MANIFEST_ICONS);
});

/** The image public/sw.js gives push notifications as their "icon" or "badge". */
function notificationImage(option: "icon" | "badge") {
  const src = read("public/sw.js").toString("utf8").match(new RegExp(`${option}: "(/icons/[^"]+)"`))?.[1];
  assert.ok(src, `public/sw.js sets the notification's ${option}`);
  return read(path.join("public", src));
}

test("push notifications show the app icon, and the five arrows in white on transparent as their badge", async () => {
  assert.ok(notificationImage("icon").equals(read(manifestIcon("192x192", "any"))), "the notification's icon is the app's");
  // Android draws the badge from its alpha channel alone, so a colored tile showed
  // as a plain white square (#401). Chrome scales badges to at most 96 px.
  const badge = await pixels(notificationImage("badge"));
  assert.equal(badge.width, 96);
  const arrows = LOGO_TURNS.map((turn) => `<path transform="rotate(${turn} 50 50)" d="${LOGO_ONE_COLOR_PATH}" />`).join("");
  const oneColor = await drawn(arrows, 96);
  for (let index = 0; index < badge.data.length; index += 4) {
    assert.ok(Math.abs(badge.data[index + 3] - oneColor.data[index + 3]) <= 2, "the badge is the arrows in one color");
    if (badge.data[index + 3] === 0) continue;
    assert.equal(Math.min(...badge.data.subarray(index, index + 3)), 255, "every visible pixel is white");
  }
  assert.equal(shapes(badge), 5);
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
 * How many separate shapes an image of the logo shows, counting pixels at least 70%
 * covered and pixels that touch at a corner as one: 5 when the arrows stand apart.
 */
function shapes({ data, width }: { data: Buffer; width: number }) {
  const left = new Set(Array.from({ length: width * width }, (_, pixel) => pixel).filter((pixel) => data[pixel * 4 + 3] >= 0.7 * 255));
  let count = 0;
  for (const start of left) {
    left.delete(start);
    count += 1;
    const stack = [start];
    while (stack.length) {
      const pixel = stack.pop()!;
      const [x, y] = [pixel % width, Math.floor(pixel / width)];
      for (let ny = Math.max(0, y - 1); ny <= Math.min(width - 1, y + 1); ny += 1) {
        for (let nx = Math.max(0, x - 1); nx <= Math.min(width - 1, x + 1); nx += 1) {
          if (left.delete(ny * width + nx)) stack.push(ny * width + nx);
        }
      }
    }
  }
  return count;
}

/**
 * Checks an image fitted to its pixels: five arrows apart, where the drawing has them and
 * in its colors. Each arrow moved by up to half a pixel, and the gaps are wider, so some of
 * the pixels along the edges differ, a bigger share of them the smaller the image.
 */
async function checkFitted(image: Buffer, name: string) {
  const fitted = await pixels(image);
  const { width } = fitted;
  assert.equal(shapes(fitted), 5, `${name}: five arrows apart`);
  // Under 28 px it's drawn with the bolder arrow.
  const small = width < 28;
  const drawing = await drawn(small ? logo.replace(LOGO_ARROW_PATH, LOGO_SMALL_ARROW_PATH) : logo, width);
  let differ = 0;
  let farthest = 0;
  for (let index = 0; index < fitted.data.length; index += 4) {
    const [alpha, drawnAlpha] = [fitted.data[index + 3], drawing.data[index + 3]];
    if (alpha >= 128 !== drawnAlpha >= 128) differ += 1;
    if (alpha < 255 || drawnAlpha < 255) continue;
    for (let channel = 0; channel < 3; channel += 1) farthest = Math.max(farthest, Math.abs(fitted.data[index + channel] - drawing.data[index + channel]));
  }
  const share = differ / width ** 2;
  assert.ok(share <= (small ? 0.08 : 0.06), `${name}: ${(share * 100).toFixed(1)}% of the pixels aren't as in the drawing`);
  assert.ok(farthest <= 16, `${name}: a color is ${farthest} of 255 from the drawing's`);
}

test("favicon.ico holds a PNG for each tab size, 16 px at the display scales from 100% to 400%, and no more than Chrome reads", () => {
  const sizes = faviconImages().map(({ size }) => size);
  assert.deepEqual(sizes, [16, 20, 24, 28, 32, 40, 48, 64]);
  // Chrome reads the eight largest: with ten, a tab at 100% showed the 24 px one scaled down (#770).
  assert.ok(sizes.length <= 8);
});

test("each tab size shows the five arrows apart, which the drawing scaled down doesn't", async () => {
  for (const { size, image } of faviconImages()) {
    await checkFitted(image, `the ${size} px tab icon`);
    assert.notEqual(shapes(await drawn(logo, size)), 5, `the drawing at ${size} px`);
  }
});

test("Open in app, in Chrome's address bar, shows the tab's icon: the manifest has the tab's 16 and 32 px images", () => {
  // Chrome draws that button from the 16 px icon, or from the 32 px one above 100% display
  // scale. Without them it scales the 192 px icon down to a pale blur (SamuelPinoP/Multi#889).
  for (const size of [16, 32]) {
    const tab = faviconImages().find((each) => each.size === size);
    assert.ok(tab?.image.equals(read(manifestIcon(`${size}x${size}`, "any"))), `the ${size} px icon is the tab's`);
  }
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

test("each of the app's logo images under 2x is its size in pixels and shows the five arrows apart", async () => {
  for (const size of LOGO_SIZES) {
    for (const scale of LOGO_SCALES) {
      const file = `public/icons/logo-${size * scale}.png`;
      const image = read(file);
      assert.equal(pngSize(image), `${size * scale}x${size * scale}`, file);
      await checkFitted(image, file);
    }
  }
});

test("logo.svg, the app's logo from 2x up, draws the arrows, light, shadow and colors of brand.ts, with nothing behind them", () => {
  assert.equal(attributes(logoSvg.match(/<svg\b[^>]*>/)?.[0]).viewBox, "0 0 100 100");
  const definition = (id: string) => attributes(logo.match(new RegExp(`<\\w+ id="${id}"[^>]*>`))?.[0]);
  const gradient = (id: string) => {
    const { x1, y1, x2, y2 } = definition(id);
    const inside = logo.split(`<linearGradient id="${id}"`)[1].split("</linearGradient>")[0];
    const stops = [...inside.matchAll(/<stop\b[^>]*>/g)].map(([tag]) => {
      const stop = attributes(tag);
      const opacity = stop["stop-opacity"];
      return { at: Number(stop.offset), color: stop["stop-color"], ...(opacity ? { opacity: Number(opacity) } : {}) };
    });
    return { from: [Number(x1), Number(y1)], to: [Number(x2), Number(y2)], stops };
  };
  assert.deepEqual(gradient("color0"), LOGO_COLOR);
  assert.deepEqual({ path: definition("under").d, ...gradient("shade") }, LOGO_SHADOW);
  assert.deepEqual({ path: definition("over").d, ...gradient("light") }, LOGO_LIGHT);
  assert.deepEqual([definition("under").fill, definition("over").fill], ["url(#shade)", "url(#light)"]);
  assert.deepEqual([definition("arrow").d, definition("left").d, definition("right").d], [LOGO_ARROW_PATH, LOGO_HEAD.left, LOGO_HEAD.right]);

  // Five groups and nothing else: each arrow turned, its color turned back, and the half that faces the top left lighter.
  const [, arrows] = logo.split("</defs>");
  const groups = [...arrows.matchAll(/<g transform="rotate\((\d+) 50 50\)">(.*?)<\/g>/g)];
  assert.equal(groups.map(([group]) => group).join(""), arrows);
  assert.deepEqual(groups.map(([, turn]) => Number(turn)), [...LOGO_TURNS]);
  for (const [, turn, uses] of groups) {
    const { gradientTransform } = definition(`color${turn}`);
    assert.equal(gradientTransform, turn === "0" ? undefined : `rotate(-${turn} 50 50)`);
    const half = ({ color, opacity }: { color: string; opacity: number }) => ({ fill: color, "fill-opacity": `${opacity}` });
    const [left, right] = LOGO_HEAD.leftIsLighter.includes(Number(turn)) ? [LOGO_HEAD.lighter, LOGO_HEAD.darker] : [LOGO_HEAD.darker, LOGO_HEAD.lighter];
    assert.deepEqual([...uses.matchAll(/<use\b[^>]*>/g)].map(([tag]) => attributes(tag)), [
      { href: "#arrow", fill: `url(#color${turn})` },
      { href: "#under" },
      { href: "#over" },
      { href: "#left", ...half(left) },
      { href: "#right", ...half(right) },
    ]);
  }
});

test("generate-app-icons.mjs draws from brand.ts, with no copy of its paths and colors", () => {
  const script = read("scripts/generate-app-icons.mjs").toString("utf8");
  assert.ok(script.includes('tsImport("../src/lib/brand.ts", import.meta.url)'), "the script reads brand.ts");
  const values = Object.entries(brand).filter(([name]) => name.startsWith("LOGO_"));
  assert.ok(values.length >= 9);
  for (const [name, value] of values) {
    // Once where it's imported, and again where it's drawn.
    assert.ok(script.split(new RegExp(`\\b${name}\\b`)).length > 2, `the script draws ${name}`);
    for (const [copy] of JSON.stringify(value).matchAll(/#(?!fff)[0-9a-f]{6}|M[\d.]+ [^"]+/g)) {
      assert.ok(!script.includes(copy), `the script has a copy of ${copy}`);
    }
  }
});

test("the logo's middle color keeps 3:1 on the page in every theme and palette, the contrast WCAG asks of icons", () => {
  const luminance = (hex: string) => {
    const [r, g, b] = [1, 3, 5]
      .map((start) => parseInt(hex.slice(start, start + 2), 16) / 255)
      .map((channel) => (channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const middle = luminance(LOGO_COLOR.stops[1].color);
  const pages = new Set([...read("src/app/globals.css").toString("utf8").matchAll(/--canvas: (#[0-9a-f]{6})/g)].map(([, color]) => color));
  assert.ok(pages.size >= 10, "five palettes, light and dark");
  for (const page of pages) {
    const [darker, lighter] = [middle, luminance(page)].sort((a, b) => a - b);
    const ratio = (lighter + 0.05) / (darker + 0.05);
    assert.ok(ratio >= 3, `${ratio.toFixed(2)}:1 on ${page}`);
  }
});

/** The color at each place along a gradient, as red, green, blue and opacity. */
function colorsAlong(stops: readonly LogoStop[]) {
  const colors = stops.map(({ at, color, opacity = 1 }) => ({ at, parts: [...[1, 3, 5].map((start) => parseInt(color.slice(start, start + 2), 16)), opacity] }));
  return (at: number) => {
    const next = colors.findIndex((stop) => stop.at >= at);
    // Before the first stop it's the first one's color, and past the last the last one's.
    if (next < 1) return colors.at(next)!.parts;
    const [from, to] = [colors[next - 1], colors[next]];
    return from.parts.map((part, index) => part + ((to.parts[index] - part) * (at - from.at)) / (to.at - from.at));
  };
}

test("the app icons show the drawing on the pale ground and soft shadow of brand.ts", async () => {
  const { shadow } = LOGO_GROUND;
  const [groundAt, shadeAt] = [colorsAlong(LOGO_GROUND.stops), colorsAlong(shadow.stops)];
  const icons = [
    { file: manifestIcon("192x192", "any"), share: 54 / 72, corners: 0 },
    { file: manifestIcon("512x512", "any"), share: 54 / 72, corners: 0 },
    { file: "public/icons/apple-touch-icon.png", share: 54 / 72, corners: 255 },
    // Android shows the middle 72 of the 82.5 dp Chrome spreads a maskable icon over.
    { file: manifestIcon("512x512", "maskable"), share: 54 / 82.5, corners: 255 },
  ];
  for (const { file, share, corners } of icons) {
    const { data, width } = await pixels(read(file));
    const drawing = await drawn(logo, width, share);
    const cornerAlpha = [0, width - 1, width * (width - 1), width * width - 1].map((pixel) => data[pixel * 4 + 3]);
    assert.deepEqual(cornerAlpha, Array(4).fill(corners), `${file}: its corners`);
    let farthest = 0;
    for (let pixel = 0; pixel < width * width; pixel += 1) {
      const index = pixel * 4;
      const drawnAlpha = drawing.data[index + 3];
      // Leave out the rounded corners and the arrows' soft edges.
      if (data[index + 3] < 255 || (drawnAlpha > 0 && drawnAlpha < 255)) continue;
      let expected: ArrayLike<number> = drawing.data.subarray(index, index + 3);
      if (drawnAlpha === 0) {
        // The pixel's place on the ground's grid of 72.
        const [x, y] = [pixel % width, Math.floor(pixel / width)].map((place) => 36 + ((place + 0.5) / width - 0.5) * (54 / share));
        const ground = groundAt((x + y) / 144);
        const shade = shadeAt(Math.hypot(x - shadow.middle[0], y - shadow.middle[1]) / shadow.radius);
        expected = ground.map((part, channel) => part + (shade[channel] - part) * shade[3]);
      }
      for (let channel = 0; channel < 3; channel += 1) farthest = Math.max(farthest, Math.abs(data[index + channel] - expected[channel]));
    }
    assert.ok(farthest <= 3, `${file}: a color is ${farthest.toFixed(1)} of 255 from the drawing's`);
  }
});

test("the logo for Google's Branding page is the drawing at 120 x 120", async () => {
  const [image, drawing] = [await pixels(read("public/icons/logo-120.png")), await drawn(logo, 120)];
  assert.equal(image.width, 120);
  for (let index = 0; index < image.data.length; index += 4) {
    const seen = drawing.data[index + 3] > 0;
    for (let part = seen ? 0 : 3; part < 4; part += 1) assert.ok(Math.abs(image.data[index + part] - drawing.data[index + part]) <= 2, `pixel ${index / 4}`);
  }
});

test("the maskable icon is opaque, and its arrows stay inside the safe zone: a circle of 40% of its size", async () => {
  const maskable = read(manifestIcon("512x512", "maskable"));
  assert.ok((await sharp(maskable).stats()).isOpaque, "no transparent corners for a launcher to show");
  const { data, width } = await pixels(maskable);
  let farthest = 0;
  for (let pixel = 0; pixel < width * width; pixel += 1) {
    // The arrows hold less red than the ground under its shadow.
    if (data[pixel * 4] >= 172) continue;
    farthest = Math.max(farthest, Math.hypot((pixel % width) + 0.5 - width / 2, Math.floor(pixel / width) + 0.5 - width / 2));
  }
  assert.ok(farthest > 0.25 * width, `the arrows reach ${Math.round(farthest)} px from the middle`);
  assert.ok(farthest <= 0.4 * width, `the arrows reach ${Math.round(farthest)} px from the middle`);
});
