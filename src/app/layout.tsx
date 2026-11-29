import type { Metadata, Viewport } from "next";
import "@fontsource-variable/plus-jakarta-sans";
import "./globals.css";

export const metadata: Metadata = {
  title: "Fashinto ERP",
  description: "Inventory, orders and customer chats in one place.",
  // For a phone's home screen (the laptop takes no notice of these).
  applicationName: "Fashinto",
  appleWebApp: { capable: true, title: "Fashinto", statusBarStyle: "default" },
  icons: { apple: "/icons/apple-touch-icon-v2.png" },
  formatDetection: { telephone: false },
};

// On a phone the page runs edge to edge, under the notch and the home bar;
// the frame keeps its own distance from them (see "safe" in globals.css).
export const viewport: Viewport = {
  themeColor: [{ media: "(max-width: 767px)", color: "#ffffff" }],
  viewportFit: "cover",
  // A phone must not zoom in each time a box with small text is tapped.
  // (A laptop's own zoom is not affected by this.)
  maximumScale: 1,
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className="h-full antialiased">
      <body className="min-h-full">{children}</body>
    </html>
  );
}
