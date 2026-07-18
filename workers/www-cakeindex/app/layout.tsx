import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "$CAKE — The Index for the AI 5-Layer Cake",
  description:
    "A clear view of the five layers shaping the AI stack: models, infrastructure, tooling, applications, and services.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
