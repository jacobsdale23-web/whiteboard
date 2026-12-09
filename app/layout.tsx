import type { Metadata, Viewport } from "next";
import "./globals.css";
import VersionWatcher from "./version-watcher";

export const metadata: Metadata = {
  title: "White Board",
  description: "Feliciana Welders project scheduling",
  // "Add to Home Screen" on iPhone / iPad opens it full screen like an app.
  appleWebApp: { capable: true, title: "White Board", statusBarStyle: "default" },
  icons: { apple: "/pwa-icon/apple" },
};

export const viewport: Viewport = {
  themeColor: "#0c2140",
  width: "device-width",
  initialScale: 1,
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <head>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link
          rel="stylesheet"
          href="https://fonts.googleapis.com/css2?family=Oswald:wght@500;600;700&family=Public+Sans:wght@400;500;600;700&family=IBM+Plex+Mono:wght@500;600&display=swap"
        />
      </head>
      <body>
        {children}
        <VersionWatcher />
      </body>
    </html>
  );
}
