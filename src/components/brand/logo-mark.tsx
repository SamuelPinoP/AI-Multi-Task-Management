import { BRAND_SEAFOAM, LOGO_ARROW_PATH, LOGO_HUB_PATH, LOGO_INK, LOGO_TILE_TRANSFORM, LOGO_TURNS } from "@/lib/brand";
import { cn } from "@/lib/cn";
import fits from "./logo-fits.json";

/** The logo's sizes in the app, in CSS pixels at the default text size. */
export type LogoSize = keyof typeof fits extends `${infer Size extends number}` ? Size : never;

const SIZE_CLASSES: Record<LogoSize, string> = { 28: "h-7 w-7", 32: "h-8 w-8", 48: "h-12 w-12" };

/**
 * The AI Multi logo (#716): five arrows round a hub, on a seafoam tile. It's
 * decorative: put the name next to it as text, so screen readers hear "AI Multi" once.
 *
 * Under 2 device pixels per CSS pixel it spans 28 to 48 pixels, where the drawing
 * falls between pixels and the hub runs into the arrows. There it's drawn fitted to
 * its size's pixels (logo-fits.json, from scripts/generate-app-icons.mjs): the hub
 * snapped to whole pixels with a ring of seafoam round it, and each arrow moved by
 * under half a pixel. Sharper screens show the drawing itself.
 */
export function LogoMark({ size, className }: { size: LogoSize; className?: string }) {
  const fit = fits[size];
  return (
    <svg viewBox="0 0 48 48" aria-hidden="true" focusable="false" className={cn(SIZE_CLASSES[size], className)}>
      <rect width="48" height="48" rx="12" fill={BRAND_SEAFOAM} />
      <g transform={LOGO_TILE_TRANSFORM} fill={LOGO_INK} className="[@media(min-resolution:2dppx)]:hidden">
        {LOGO_TURNS.map((turn, index) => (
          <path
            key={turn}
            d={LOGO_ARROW_PATH}
            transform={`translate(${fit.moves[index].join(" ")}) rotate(${turn} 50 50)`}
            {...(fit.stroke ? { stroke: LOGO_INK, strokeWidth: fit.stroke } : {})}
          />
        ))}
        <circle cx="50" cy="50" r={fit.clear} fill={BRAND_SEAFOAM} />
        <circle cx="50" cy="50" r={fit.hub} />
      </g>
      <g transform={LOGO_TILE_TRANSFORM} fill={LOGO_INK} className="hidden [@media(min-resolution:2dppx)]:inline">
        {LOGO_TURNS.map((turn) => (
          <path key={turn} d={LOGO_ARROW_PATH} transform={`rotate(${turn} 50 50)`} />
        ))}
        <path d={LOGO_HUB_PATH} />
      </g>
    </svg>
  );
}
