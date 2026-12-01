import React from 'react';
import type { Metadata, Viewport } from 'next';
import './globals.css';

export const metadata: Metadata = {
  metadataBase: new URL('https://events-ye.services'),
  title: 'EventLedger — Venue & Conference Enterprise ERP',
  description: 'Multi-tenant wedding hall, venue & conference ERP and interactive client portal.',
  applicationName: 'EventLedger',
  manifest: '/manifest.json',
  icons: {
    icon: [
      { url: '/favicon.svg', type: 'image/svg+xml' },
      { url: '/brand/eventledger-icon-512.png', sizes: '512x512', type: 'image/png' },
      { url: '/brand/eventledger-icon-192.png', sizes: '192x192', type: 'image/png' },
    ],
    shortcut: [{ url: '/brand/eventledger-icon-512.png', type: 'image/png' }],
    apple: [{ url: '/brand/apple-touch-icon.png', sizes: '180x180', type: 'image/png' }],
  },
  openGraph: {
    type: 'website',
    siteName: 'EventLedger | إيفنت ليدجر',
    url: 'https://events-ye.services',
    title: 'EventLedger — Venue & Conference Enterprise ERP',
    description: 'Multi-tenant wedding hall, venue & conference ERP and interactive client portal.',
    locale: 'ar_YE',
    alternateLocale: ['en_US'],
    images: [
      {
        url: '/brand/eventledger-icon-512.png',
        width: 512,
        height: 512,
        alt: 'EventLedger — إيفنت ليدجر',
        type: 'image/png',
      },
    ],
  },
  twitter: {
    card: 'summary',
    title: 'EventLedger — Venue & Conference Enterprise ERP',
    description: 'Multi-tenant wedding hall, venue & conference ERP and interactive client portal.',
    images: ['/brand/eventledger-icon-512.png'],
  },
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
  themeColor: '#D4AF37',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="ar" dir="rtl" suppressHydrationWarning>
      <body className="min-h-screen w-full max-w-full min-w-0 overflow-x-clip bg-slate-50 text-slate-900 antialiased dark:bg-slate-950 dark:text-slate-100">
        {children}
      </body>
    </html>
  );
}
