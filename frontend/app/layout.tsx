import type { Metadata, Viewport } from "next";

import { GlobalWeb3Providers } from "@/components/global-web3-providers";
import { Providers } from "@/components/providers";
import { SiteNav } from "@/components/site-nav";
import { getProductEnvironment } from "@/lib/product-environment";
import { getPublicWeb3Config } from "@/lib/web3/server-config";

import "./globals.css";

const title = "$CAKE — The Crowd-Powered AI Five Layer Cake Index";
const description =
  "One rules-based index spanning energy, chips, infrastructure, models, and applications—with optional stake-weighted crowd signaling.";
const productEnvironment = getProductEnvironment();

export const metadata: Metadata = {
  metadataBase: new URL(productEnvironment.siteUrl),
  title,
  description,
  applicationName: "$CAKE",
  category: "finance",
  keywords: [
    "CAKE",
    "AI index",
    "HyperEVM",
    "ERC4626",
    "crowd governance",
    "tokenized index",
  ],
  alternates: {
    canonical: "/",
  },
  openGraph: {
    type: "website",
    url: "/",
    siteName: "$CAKE",
    title,
    description,
    images: [
      {
        url: "/og.png",
        width: 1200,
        height: 630,
        alt: "$CAKE, the crowd-powered AI Five Layer Cake Index",
      },
    ],
  },
  twitter: {
    card: "summary_large_image",
    title,
    description,
    images: ["/og.png"],
  },
  robots: {
    index: productEnvironment.indexable,
    follow: productEnvironment.indexable,
  },
};

export const viewport: Viewport = {
  colorScheme: "light",
  themeColor: "#f4f5ed",
  width: "device-width",
  initialScale: 1,
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const web3 = getPublicWeb3Config();
  const web3Config = web3.status === "enabled" ? web3.config : null;

  return (
    <html lang="en" suppressHydrationWarning>
      <body>
        <Providers>
          <GlobalWeb3Providers config={web3Config}>
            <SiteNav
              web3Enabled={web3Config !== null}
              network={web3Config?.network ?? null}
            />
            {children}
          </GlobalWeb3Providers>
        </Providers>
      </body>
    </html>
  );
}
