import type { Metadata, Viewport } from "next";
import "@fontsource/caveat/400.css";
import "@fontsource/caveat/700.css";
import "@fontsource/special-elite/400.css";
import "./globals.css";

export const metadata: Metadata = {
  title: "Vision board",
  description: "A private corkboard for plans and ideas.",
  robots: { index: false, follow: false },
  appleWebApp: { capable: true, title: "Vision board", statusBarStyle: "black-translucent" },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  maximumScale: 1,
  userScalable: false,
  viewportFit: "cover",
  themeColor: "#5b3a1f",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
