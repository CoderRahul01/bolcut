import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "BolCut — Speak. Edit. Publish.",
  description: "Voice-first deterministic AI video editor for English, Hindi, and Hinglish.",
  icons: {
    icon: "/icon.png",
    apple: "/icon.png",
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body className="min-h-screen bg-[#F8F9FC] text-[#24232B] antialiased selection:bg-[#EEE9FA] selection:text-[#24232B]">
        {children}
      </body>
    </html>
  );
}
