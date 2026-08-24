import type { Metadata } from "next";
import "./globals.css";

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
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
