// Development only (`next dev` with ?devwallet=1): an injected EIP-1193 wallet for testing the app without a
// browser extension. Its key is generated in this tab and kept in this browser's localStorage; it never leaves the browser and is
// a throwaway testnet key. Production builds drop this module's body (NODE_ENV check).
import type { Hex } from 'viem';
import { generatePrivateKey } from 'viem/accounts';

import { localWallet } from './localWallet';

export function installDevWallet() {
  if (process.env.NODE_ENV !== 'development') return;
  if (typeof window === 'undefined' || !new URLSearchParams(window.location.search).has('devwallet')) return;
  let key = localStorage.getItem('fathom-dev-key') as Hex | null;
  if (!key) {
    key = generatePrivateKey();
    localStorage.setItem('fathom-dev-key', key);
  }
  const { address, provider } = localWallet(key);
  window.ethereum = provider as NonNullable<typeof window.ethereum>;
  console.log(`[dev wallet] ${address}`);
}
