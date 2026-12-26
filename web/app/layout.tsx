import type { Metadata, Viewport } from 'next';
import { IBM_Plex_Mono, Inter_Tight } from 'next/font/google';
import Link from 'next/link';
import type { ReactNode } from 'react';

import { WalletProvider } from '@/lib/wallet';
import { REPO_URL, SITE_URL } from '@/lib/config';
import { ConnectButton } from '@/components/ConnectButton';
import { GuestBar } from '@/components/GuestBar';
import { Nav } from '@/components/Nav';

import './globals.css';

// Downloaded when the site is built and served from it, so a visitor's browser never calls Google.
const sans = Inter_Tight({ subsets: ['latin'], variable: '--font-sans' });
const mono = IBM_Plex_Mono({ subsets: ['latin'], weight: ['400', '500'], variable: '--font-mono' });

const title = 'Fathom: trade without showing your hand';
const description =
  'A private market on BNB Chain, live on BSC testnet. Order sizes, price limits and balances stay encrypted with Zama FHE. Whether you buy or sell is public.';

// The image of both cards is app/opengraph-image.tsx; the favicon is app/icon.svg.
export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  title,
  description,
  openGraph: { type: 'website', siteName: 'Fathom', url: '/', title, description },
  twitter: { card: 'summary_large_image', title, description },
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  colorScheme: 'light',
  themeColor: '#f5f2ec',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={`${sans.variable} ${mono.variable}`}>
      <body>
        <WalletProvider>
          <header className="top">
            <div className="wrap">
              <Link href="/" className="brand">
                <svg width="26" height="26" viewBox="0 0 64 64" aria-hidden="true">
                  <circle cx="32" cy="32" r="26" fill="none" stroke="#14130f" strokeWidth="9" />
                  <rect x="4" y="27" width="56" height="10" fill="#f0b90b" />
                </svg>
                Fathom
              </Link>
              <Nav />
              <ConnectButton />
            </div>
          </header>
          <GuestBar />
          {children}
          <footer>
            <div className="wrap">
              <p>
                BSC testnet only (chain 97). Test tokens have no value. The BNB price comes from the Chainlink BNB/USD
                feed on BSC testnet. Contracts and every number on this site can be checked with{' '}
                <code>pnpm verify</code> in the repository.
              </p>
              <a href={REPO_URL}>Repository</a>
            </div>
          </footer>
        </WalletProvider>
      </body>
    </html>
  );
}
