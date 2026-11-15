import type { MetadataRoute } from "next";

/** Installable coordinator app ("Add to Home Screen" on the tablet). */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Resonance Event Operations",
    short_name: "Resonance",
    start_url: "/events",
    display: "standalone",
    background_color: "#f5f7f6",
    theme_color: "#f5f7f6",
    icons: [{ src: "/icon.svg", sizes: "any", type: "image/svg+xml", purpose: "any" }],
  };
}
