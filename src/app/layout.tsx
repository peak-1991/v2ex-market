import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import "./globals.css";

const siteTitle = "V2EX 龙虎榜 · Solana 链上交易钱包排行";
const siteDescription =
  "非官方的 $V2EX 龙虎榜：展示 $V2EX 与 SOL 当前价格，以及近 24 小时主池成交额、买入额、卖出额最高的 10 个交易钱包。";

export const metadata: Metadata = {
  title: { default: siteTitle, template: "%s · V2EX 龙虎榜" },
  description: siteDescription,
  applicationName: "V2EX 龙虎榜",
  keywords: ["V2EX", "Solana", "SOL", "龙虎榜", "链上数据", "DEX", "PumpSwap"],
  openGraph: {
    title: siteTitle,
    description: siteDescription,
    type: "website",
    locale: "zh_CN",
    siteName: "V2EX 龙虎榜",
  },
  twitter: {
    card: "summary",
    title: siteTitle,
    description: siteDescription,
  },
  robots: { index: true, follow: true },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: "#08090c",
};

// Applies the saved theme before first paint so there is no light/dark flash.
// Dark is the signature look; a saved "light" choice always wins.
const themeScript = `(function(){try{var t=localStorage.getItem('v2ex-theme');document.documentElement.dataset.theme=(t==='light'||t==='dark')?t:'dark';}catch(e){document.documentElement.dataset.theme='dark';}})();`;

export default function RootLayout({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <html lang="zh-CN" data-theme="dark" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeScript }} />
      </head>
      <body>{children}</body>
    </html>
  );
}
