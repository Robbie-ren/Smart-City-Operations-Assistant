import type { Metadata } from "next";
import { Inter, JetBrains_Mono } from "next/font/google";
import "./globals.css";

/*
 * Inter for the interface, JetBrains Mono for anything an operator reads as
 * an identifier — incident ids, tool names, timings, node names. Both are
 * self-hosted by next/font, so there is no external request at runtime and
 * no layout shift while a webfont loads.
 */
const sans = Inter({
  subsets: ["latin"],
  variable: "--font-sans",
  display: "swap",
});

const mono = JetBrains_Mono({
  subsets: ["latin"],
  variable: "--font-mono",
  display: "swap",
});

export const metadata: Metadata = {
  title: "Meridian City — Operations Assistant",
  description:
    "An AI-powered smart city operations assistant built on LangGraph.js, for a simulated city.",
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en" className={`${sans.variable} ${mono.variable}`}>
      <body>{children}</body>
    </html>
  );
}
