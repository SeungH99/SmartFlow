import type { Metadata } from "next";
import type { ReactNode } from "react";
import { familjenGrotesk, ibmPlexMono, pretendard } from "./fonts";
import "./globals.css";

export const metadata: Metadata = {
  title: { default: "SmartFlow ERP", template: "%s · SmartFlow ERP" },
};

const fontVariables = [familjenGrotesk.variable, ibmPlexMono.variable, pretendard.variable].join(" ");

export default function RootLayout({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <html lang="ko" className={fontVariables}>
      <body>{children}</body>
    </html>
  );
}
