import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Long-Tail Exit & Wallet Guardian",
  description:
    "Phantom shows your paper balance. We show — and rescue — what you can actually exit. Powered by CoinGecko API.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
