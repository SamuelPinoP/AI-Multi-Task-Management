import type { MetadataRoute } from "next";

/** Web app manifest (SMART-10), served at /manifest.webmanifest. Icons: scripts/generate-app-icons.mjs. */
export default function manifest(): MetadataRoute.Manifest {
  return {
    id: "/",
    name: "AI Multi",
    short_name: "AI Multi",
    description: "Tasks, notes, events and projects in one place. Pages you've opened stay readable offline.",
    start_url: "/",
    scope: "/",
    display: "standalone",
    background_color: "#f6f8f7",
    theme_color: "#0a6f68",
    categories: ["productivity"],
    // Chrome on a computer keeps the icons of an installed copy until the address of the
    // largest changes (#770, https://developer.chrome.com/blog/improvements-to-web-app-updates).
    // So when one of them changes, all get the next number, here and in the script.
    icons: [
      // "Open in app", in Chrome's address bar, shows one of these two. They're the browser
      // tab's: without them it's the 192 px icon scaled down to a blur (SamuelPinoP/Multi#889).
      { src: "/icons/icon-16-v3.png", sizes: "16x16", type: "image/png", purpose: "any" },
      { src: "/icons/icon-32-v3.png", sizes: "32x32", type: "image/png", purpose: "any" },
      { src: "/icons/icon-192-v3.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icons/icon-512-v3.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/icons/maskable-512-v3.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
    shortcuts: [
      { name: "My day", url: "/today" },
      { name: "Tasks", url: "/tasks" },
      { name: "Calendar", url: "/events" },
      { name: "Projects", url: "/projects" },
    ],
  };
}
