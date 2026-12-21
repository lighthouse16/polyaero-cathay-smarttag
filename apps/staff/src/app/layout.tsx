import type { Metadata, Viewport } from "next";
import "./globals.css";

export const metadata: Metadata = {
  metadataBase: new URL("https://cathay.haidangtrih.me"),
  title: "Cathay Pacific | Ground Operations — Transfer Control",
  description:
    "Cathay Pacific Ground Operations baggage transfer control and trace",
  alternates: {
    canonical: "/",
  },
  openGraph: {
    title: "Cathay Pacific | Ground Operations — Transfer Control",
    description:
      "Cathay Pacific Ground Operations baggage transfer control and trace",
    url: "https://cathay.haidangtrih.me/",
    siteName: "Baggage Recovery Copilot",
    type: "website",
    images: [
      {
        url: "/og-image.png",
        width: 1200,
        height: 630,
        alt: "Cathay Pacific Ground Operations — Baggage Transfer & Recovery Copilot",
      },
    ],
  },
  twitter: {
    card: "summary_large_image",
    title: "Cathay Pacific | Ground Operations — Transfer Control",
    description:
      "Cathay Pacific Ground Operations baggage transfer control and trace",
    images: ["/og-image.png"],
  },
};

const jsonLd = {
  "@context": "https://schema.org",
  "@type": "WebApplication",
  name: "Cathay Pacific Ground Operations — Baggage Transfer & Recovery Copilot",
  url: "https://cathay.haidangtrih.me/",
  description:
    "Static frontend prototype for ground operations baggage transfer control, risk assessment, and SmartTag E-ink recovery coordination.",
  applicationCategory: "BusinessApplication",
  operatingSystem: "Web",
  author: {
    "@type": "Person",
    name: "Hai Dang Trinh",
    url: "https://haidangtrih.me/",
    email: "dqmgbeo@gmail.com",
  },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en">
      <head>
        <link rel="alternate" type="text/markdown" href="/index.md" />
        <link rel="author" href="https://haidangtrih.me/" />
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd) }}
        />
      </head>
      <body>{children}</body>
    </html>
  );
}
