'use client';

// Wallet connection through the browser wallet (window.ethereum: MetaMask, Rabby, Trust, OKX, and the in-app
// browsers of mobile wallets), or the guest wallet of this browser (lib/guest.ts). Also builds the Zama SDK for this wallet, lazily, because it loads WASM.
import type { ZamaSDK } from '@zama-fhe/sdk';
import type { Abi, Address, EIP1193Provider, Hex, WalletClient } from 'viem';
import { createWalletClient, custom, numberToHex } from 'viem';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';

import { chain, publicClient, rpcProvider, rpcUrls } from './config';
import { installDevWallet } from './devWallet';
import { forgetGuest, startGuest, STORED_AS, storedGuest } from './guest';
import { localWallet } from './localWallet';

declare global {
  interface Window {
    ethereum?: EIP1193Provider & { on?: (e: string, f: (...a: unknown[]) => void) => void };
  }
}

interface Wallet {
  account?: Address;
  chainId?: number;
  hasWallet: boolean;
  /** The account is this browser's guest wallet. */
  guest: boolean;
  connect: () => Promise<void>;
  /** Makes a guest wallet and waits for its tBNB. */
  connectGuest: (step: (s: string) => void) => Promise<void>;
  forgetGuest: () => void;
  switchChain: () => Promise<void>;
  /** Sends a transaction, waits for its receipt, and throws if it reverted. */
  write: (address: Address, abi: Abi, functionName: string, args: readonly unknown[]) => Promise<Hex>;
  sdk: () => Promise<ZamaSDK>;
}

const Ctx = createContext<Wallet | null>(null);

export function WalletProvider({ children }: { children: ReactNode }) {
  const [account, setAccount] = useState<Address>();
  const [chainId, setChainId] = useState<number>();
  const [hasWallet, setHasWallet] = useState(false);
  const [guest, setGuest] = useState(false);
  const guestRef = useRef<EIP1193Provider | null>(null);
  const sdkRef = useRef<{ account: Address; sdk: Promise<ZamaSDK> } | null>(null);

  /** Uses this browser's guest wallet if there is one with tBNB, otherwise the browser wallet. */
  const load = useCallback(() => {
    const stored = storedGuest();
    sdkRef.current = null;
    if (stored?.funded) {
      const { address, provider } = localWallet(stored.key);
      guestRef.current = provider;
      setGuest(true);
      setAccount(address);
      setChainId(chain.id);
      return;
    }
    guestRef.current = null;
    setGuest(false);
    setAccount(undefined);
    const eth = window.ethereum;
    if (!eth) return;
    void eth.request({ method: 'eth_accounts' }).then((a) => {
      if (!guestRef.current) setAccount((a as Address[])[0]);
    });
    void eth.request({ method: 'eth_chainId' }).then((c) => {
      if (!guestRef.current) setChainId(Number(c));
    });
  }, []);

  useEffect(() => {
    installDevWallet();
    const eth = window.ethereum;
    setHasWallet(!!eth);
    load();
    eth?.on?.('accountsChanged', (a) => {
      if (!guestRef.current) setAccount((a as Address[])[0]);
    });
    eth?.on?.('chainChanged', (c) => {
      if (!guestRef.current) setChainId(Number(c));
    });
    // Made or forgotten in another tab.
    const other = (e: StorageEvent) => {
      if (e.key === STORED_AS || e.key === null) load();
    };
    window.addEventListener('storage', other);
    return () => {
      window.removeEventListener('storage', other);
    };
  }, [load]);

  const connectGuest = useCallback(
    async (step: (s: string) => void) => {
      await startGuest(step);
      load();
    },
    [load],
  );
  const forget = useCallback(() => {
    forgetGuest();
    load();
  }, [load]);

  const connect = useCallback(async () => {
    const eth = window.ethereum;
    if (!eth) throw new Error('No browser wallet found. Open this page in a wallet app, or install MetaMask.');
    const accounts = (await eth.request({ method: 'eth_requestAccounts' })) as Address[];
    setAccount(accounts[0]);
    setChainId(Number(await eth.request({ method: 'eth_chainId' })));
  }, []);

  const switchChain = useCallback(async () => {
    const eth = guestRef.current ?? window.ethereum;
    if (!eth) return;
    const id = numberToHex(chain.id);
    try {
      await eth.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: id }] });
    } catch {
      await eth.request({
        method: 'wallet_addEthereumChain',
        params: [
          {
            chainId: id,
            chainName: 'BNB Smart Chain Testnet',
            nativeCurrency: { name: 'tBNB', symbol: 'tBNB', decimals: 18 },
            // Wallets use the first one, so the RPC that answered this browser goes first.
            rpcUrls: rpcUrls(),
            blockExplorerUrls: ['https://testnet.bscscan.com'],
          },
        ],
      });
    }
    setChainId(Number(await eth.request({ method: 'eth_chainId' })));
  }, []);

  const walletClient = useCallback((): WalletClient => {
    const eth = guestRef.current ?? window.ethereum;
    if (!eth || !account) throw new Error('Connect your wallet first.');
    return createWalletClient({ account, chain, transport: custom(eth) });
  }, [account]);

  const write = useCallback(
    async (address: Address, abi: Abi, functionName: string, args: readonly unknown[]) => {
      if (chainId !== chain.id) throw new Error('Switch your wallet to BSC testnet first.');
      const wc = walletClient();
      // Simulating first turns a revert into a readable error before the wallet asks to sign.
      const { request } = await publicClient.simulateContract({ account: account!, address, abi, functionName, args });
      const hash = await wc.writeContract({ ...request, account: account!, chain });
      const receipt = await publicClient.waitForTransactionReceipt({ hash });
      if (receipt.status !== 'success') throw new Error(`Transaction reverted: ${hash}`);
      return hash;
    },
    [account, chainId, walletClient],
  );

  const sdk = useCallback(async () => {
    if (!account) throw new Error('Connect your wallet first.');
    if (sdkRef.current?.account !== account) {
      const wc = walletClient();
      // A guest signs without a pop-up, so its decryption key need not be stored: nothing is left once it is forgotten.
      const isGuest = !!guestRef.current;
      const make = async () => {
        const [{ ZamaSDK, indexedDBStorage, memoryStorage }, { createConfig }, { web }, { bscTestnet: fheBscTestnet }] =
          await Promise.all([
            import('@zama-fhe/sdk'),
            import('@zama-fhe/sdk/viem'),
            import('@zama-fhe/sdk/web'),
            import('@zama-fhe/sdk/chains'),
          ]);
        const fheChain = { ...fheBscTestnet, network: rpcProvider };
        return new ZamaSDK(
          createConfig({
            chains: [fheChain],
            publicClient,
            walletClient: wc,
            storage: isGuest ? memoryStorage : indexedDBStorage,
            relayers: { [fheChain.id]: web() },
          }),
        );
      };
      sdkRef.current = { account, sdk: make() };
      sdkRef.current.sdk.catch(() => (sdkRef.current = null));
    }
    return sdkRef.current.sdk;
  }, [account, walletClient]);

  const value = useMemo(
    () => ({
      account,
      chainId,
      hasWallet,
      guest,
      connect,
      connectGuest,
      forgetGuest: forget,
      switchChain,
      write,
      sdk,
    }),
    [account, chainId, hasWallet, guest, connect, connectGuest, forget, switchChain, write, sdk],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useWallet() {
  const w = useContext(Ctx);
  if (!w) throw new Error('useWallet outside WalletProvider');
  return w;
}
