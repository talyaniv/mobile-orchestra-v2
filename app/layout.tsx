import "./globals.css";
import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Mobile Devices Orchestra",
  description: "Creating and operating a Mobile Device Orchestra",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    // Browser extensions inject attributes into <html> before React loads
    // (e.g. __gcrremoteframetoken); don't report those as hydration errors.
    // Only applies to this element's own attributes, not its children.
    <html lang="en" suppressHydrationWarning>
      <body>{children}</body>
    </html>
  );
}
