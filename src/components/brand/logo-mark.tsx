import { BRAND_SEAFOAM, LOGO_ARROW_PATH, LOGO_HUB_PATH, LOGO_INK, LOGO_TILE_TRANSFORM, LOGO_TURNS } from "@/lib/brand";

/**
 * The AI Multi logo (#716): five arrows round a hub, on a seafoam tile. It's
 * decorative: put the name next to it as text, so screen readers hear "AI Multi" once.
 */
export function LogoMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 48 48" aria-hidden="true" focusable="false" className={className}>
      <rect width="48" height="48" rx="12" fill={BRAND_SEAFOAM} />
      <g transform={LOGO_TILE_TRANSFORM} fill={LOGO_INK}>
        {LOGO_TURNS.map((turn) => (
          <path key={turn} d={LOGO_ARROW_PATH} transform={`rotate(${turn} 50 50)`} />
        ))}
        <path d={LOGO_HUB_PATH} />
      </g>
    </svg>
  );
}
