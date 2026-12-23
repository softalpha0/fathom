import type { Metadata, Viewport } from 'next';
import Link from 'next/link';
import type { ReactNode } from 'react';

import { WalletProvider } from '@/lib/wallet';
import { REPO_URL, SITE_URL } from '@/lib/config';
import { ConnectButton } from '@/components/ConnectButton';

import './globals.css';

const title = 'Fathom: trade on BNB Chain without showing your order';
const description =
  'A private batch market on BSC testnet. Order sizes, limits and balances stay encrypted with Zama FHE, so there is nothing to front-run.';

// The image of both cards is app/opengraph-image.tsx; the favicon is app/icon.svg.
export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  title,
  description,
  openGraph: { type: 'website', siteName: 'Fathom', url: '/', title, description },
  twitter: { card: 'summary_large_image', title, description },
};

export const viewport: Viewport = { width: 'device-width', initialScale: 1 };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        <WalletProvider>
          <header className="top">
            <Link href="/" className="brand">
              Fath<span>o</span>m
            </Link>
            <nav>
              <Link href="/trade">Trade</Link>
              <Link href="/auditor">Auditor</Link>
              <a href={REPO_URL}>Code</a>
            </nav>
            <ConnectButton />
          </header>
          {children}
          <footer>
            BSC testnet only (chain 97). Test tokens have no value. Prices come from the Chainlink BNB/USD feed on BSC
            testnet. Contracts and every number on this site can be checked with <code>pnpm verify</code> in the{' '}
            <a href={REPO_URL}>repository</a>.
          </footer>
        </WalletProvider>
      </body>
    </html>
  );
}
