import { cn } from "@/lib/cn";

/** The logo's sizes in the app, in CSS pixels at the default text size. */
export const LOGO_SIZES = [28, 32, 36, 48] as const;
export type LogoSize = (typeof LOGO_SIZES)[number];
/** The display scales under 2x, each with an image of the logo fitted to its pixels. */
export const LOGO_SCALES = [1, 1.25, 1.5, 1.75] as const;

const SIZE_CLASSES: Record<LogoSize, string> = { 28: "h-7 w-7", 32: "h-8 w-8", 36: "h-9 w-9", 48: "h-12 w-12" };

/** The logo's image for each display scale, as `srcset` lists them: fitted under 2x, then the drawing. */
export function logoSrcSet(size: LogoSize) {
  return [...LOGO_SCALES.map((scale) => `/icons/logo-${size * scale}.png ${scale}x`), "/icons/logo.svg 2x"].join(", ");
}

/**
 * The AI Multi logo (#770): five arrows woven together, in their own colors, with
 * nothing behind them. It looks the same in light and dark. It's decorative: put the
 * name next to it as text, so screen readers hear "AI Multi" once.
 *
 * Under 2 device pixels per CSS pixel it spans 28 to 84 pixels, where the drawing
 * falls between pixels and the arrows run together (#732). As app icons come for
 * each screen density, each size has an image for each display scale from 100% to
 * 175%, fitted to its pixels by scripts/generate-app-icons.mjs, and the browser
 * draws the one for the screen pixel for pixel. From 2x up it's the drawing itself,
 * logo.svg, and so it is at the other text sizes, which make the logo a size no
 * image is made for.
 */
export function LogoMark({ size, className }: { size: LogoSize; className?: string }) {
  return (
    <span className={cn("block", SIZE_CLASSES[size], className)}>
      {/* eslint-disable-next-line @next/next/no-img-element -- next/image resizes one image; these are made for each scale. */}
      <img
        src={`/icons/logo-${size}.png`}
        srcSet={logoSrcSet(size)}
        width={size}
        height={size}
        alt=""
        draggable={false}
        className="h-full w-full text-scaled:hidden"
      />
      {/* eslint-disable-next-line @next/next/no-img-element -- the drawing, loaded only when shown. */}
      <img
        src="/icons/logo.svg"
        width={size}
        height={size}
        alt=""
        draggable={false}
        loading="lazy"
        className="hidden h-full w-full text-scaled:block"
      />
    </span>
  );
}
