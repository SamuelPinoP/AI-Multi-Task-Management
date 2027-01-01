import type { NextConfig } from "next";

/**
 * The library that runs the speech model (#802) asks for the runtime that also uses the graphics chip: 29 MB. The one for the
 * processor alone is 15 MB, and has the same functions.
 */
const SPEECH_RUNTIME = { asked: "onnxruntime-web/webgpu", used: "onnxruntime-web/wasm" };

const nextConfig: NextConfig = {
  // Turbopack builds on Vercel and in CI, and webpack in local worktrees and for Playwright.
  turbopack: { resolveAlias: { [SPEECH_RUNTIME.asked]: SPEECH_RUNTIME.used } },
  webpack(config) {
    config.resolve.alias[`${SPEECH_RUNTIME.asked}$`] = SPEECH_RUNTIME.used;
    return config;
  },
  // The dev-only route badge sat on top of the sidebar's Collapse button and
  // the phone Home tab. Build and runtime errors still open the dev overlay.
  devIndicators: false,
  // The Android emulator opens the computer's dev server at 10.0.2.2 (#687), which next dev otherwise
  // refuses its scripts to. Only next dev reads this.
  allowedDevOrigins: ["10.0.2.2"],
  experimental: {
    proxyClientMaxBodySize: "110mb",
  },
  async headers() {
    return [
      {
        // The microphone, for speaking to the AI (#781), is for AI Multi's own pages, never another site's inside them.
        source: "/:path*",
        headers: [{ key: "Permissions-Policy", value: "microphone=(self)" }],
      },
      {
        // Browsers check for a new service worker on every visit; never serve a stale one.
        source: "/sw.js",
        headers: [
          { key: "Cache-Control", value: "no-cache, no-store, must-revalidate" },
          { key: "Content-Security-Policy", value: "default-src 'self'; script-src 'self'" },
        ],
      },
      {
        // The consent page for AI apps (#477) never loads inside another site's frame, where Allow could be clicked unseen.
        source: "/oauth/:path*",
        headers: [
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Content-Security-Policy", value: "frame-ancestors 'none'" },
        ],
      },
    ];
  },
};

export default nextConfig;
