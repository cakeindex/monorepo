import type { Metadata, Viewport } from "next";
import "@fontsource-variable/manrope";
import "@fontsource-variable/newsreader";

import { Providers } from "@/components/providers";

import "./globals.css";

export const metadata: Metadata = {
  metadataBase: new URL("https://cakeindex.com"),
  title: {
    default: "$CAKE — The Five Layer Cake Index",
    template: "%s · $CAKE",
  },
  description:
    "A rules-based, crowd-governed index for the five layers of the AI economy.",
  applicationName: "$CAKE",
  openGraph: {
    type: "website",
    title: "$CAKE — The Five Layer Cake Index",
    description:
      "One transparent index spanning models, infrastructure, tooling, applications, and services.",
    siteName: "$CAKE",
  },
  twitter: {
    card: "summary",
    title: "$CAKE — The Five Layer Cake Index",
    description:
      "One transparent index spanning the five layers of the AI economy.",
  },
};

export const viewport: Viewport = {
  colorScheme: "light dark",
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#f7f8f3" },
    { media: "(prefers-color-scheme: dark)", color: "#0d120f" },
  ],
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" suppressHydrationWarning>
      <body>
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
