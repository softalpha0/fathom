// Development only (`next dev` with ?devwallet=1): an injected EIP-1193 wallet for testing the app without a
// browser extension. Its key is generated in this tab and kept in this browser's localStorage; it never leaves the browser and is
// a throwaway testnet key. Production builds drop this module's body (NODE_ENV check).
import type { Hex } from 'viem';
import { createWalletClient, http } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';

import { chain, publicClient, RPC_URL } from './config';

export function installDevWallet() {
  if (process.env.NODE_ENV !== 'development') return;
  if (typeof window === 'undefined' || !new URLSearchParams(window.location.search).has('devwallet')) return;
  let key = localStorage.getItem('fathom-dev-key') as Hex | null;
  if (!key) {
    key = generatePrivateKey();
    localStorage.setItem('fathom-dev-key', key);
  }
  const account = privateKeyToAccount(key);
  const wc = createWalletClient({ account, chain, transport: http(RPC_URL) });
  const listeners: Record<string, ((...a: unknown[]) => void)[]> = {};
  const provider = {
    isFathomDevWallet: true,
    on: (e: string, f: (...a: unknown[]) => void) => (listeners[e] ??= []).push(f),
    removeListener: () => undefined,
    async request({ method, params }: { method: string; params?: unknown[] }) {
      const p = (params ?? []) as never[];
      switch (method) {
        case 'eth_accounts':
        case 'eth_requestAccounts':
          return [account.address];
        case 'eth_chainId':
          return `0x${chain.id.toString(16)}`;
        case 'wallet_switchEthereumChain':
        case 'wallet_addEthereumChain':
          return null;
        case 'eth_sendTransaction': {
          const tx = p[0] as { to: Hex; data?: Hex; value?: Hex; gas?: Hex };
          return wc.sendTransaction({
            to: tx.to,
            data: tx.data,
            value: tx.value ? BigInt(tx.value) : undefined,
            gas: tx.gas ? BigInt(tx.gas) : undefined,
          });
        }
        case 'eth_signTypedData_v4': {
          const typed = JSON.parse(p[1] as string) as Parameters<typeof account.signTypedData>[0];
          return account.signTypedData(typed);
        }
        case 'personal_sign':
          return account.signMessage({ message: { raw: p[0] as Hex } });
        default:
          return publicClient.request({ method, params } as never);
      }
    },
  };
  window.ethereum = provider as unknown as NonNullable<typeof window.ethereum>;
  console.log(`[dev wallet] ${account.address}`);
}
