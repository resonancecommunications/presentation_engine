import type { Metadata, Viewport } from "next";
import "@resonance/ui/fonts.css";
import "@resonance/ui/tokens.css";
import "@resonance/ui/base.css";
import "./globals.css";

export const metadata: Metadata = {
  title: "Resonance Event Operations",
  description: "Event operations platform for Resonance",
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: "#f5f7f6",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
