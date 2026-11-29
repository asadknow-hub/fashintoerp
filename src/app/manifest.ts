import type { MetadataRoute } from "next";

// What a phone needs to put the system on its home screen as an app of its
// own: its name, its icon, and that it opens full screen without the
// browser's bars.
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Fashinto ERP",
    short_name: "Fashinto",
    description: "Orders, stock and accounts in one place.",
    id: "/",
    start_url: "/",
    scope: "/",
    display: "standalone",
    orientation: "portrait",
    background_color: "#f7f6fd",
    theme_color: "#ffffff",
    // A phone that has the app installed only fetches an icon again when its
    // address changes: when the picture changes, raise the number in the names.
    icons: [
      { src: "/icons/icon-192-v2.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icons/icon-512-v2.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/icons/icon-maskable-192-v2.png", sizes: "192x192", type: "image/png", purpose: "maskable" },
      { src: "/icons/icon-maskable-512-v2.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
    // Held down on the icon: straight to the two things done all day.
    shortcuts: [
      { name: "Create Order", url: "/orders/new", icons: [{ src: "/icons/icon-192-v2.png", sizes: "192x192" }] },
      { name: "Orders", url: "/orders", icons: [{ src: "/icons/icon-192-v2.png", sizes: "192x192" }] },
    ],
  };
}
