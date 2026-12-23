'use client';

// Wallet connection through the browser wallet (window.ethereum: MetaMask, Rabby, Trust, OKX, and the in-app
// browsers of mobile wallets). Also builds the Zama SDK for this wallet, lazily, because it loads WASM.
import type { ZamaSDK } from '@zama-fhe/sdk';
import type { Abi, Address, EIP1193Provider, Hex, WalletClient } from 'viem';
import { createWalletClient, custom, numberToHex } from 'viem';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';

import { chain, publicClient, rpcProvider, rpcUrls } from './config';
import { installDevWallet } from './devWallet';

declare global {
  interface Window {
    ethereum?: EIP1193Provider & { on?: (e: string, f: (...a: unknown[]) => void) => void };
  }
}

interface Wallet {
  account?: Address;
  chainId?: number;
  hasWallet: boolean;
  connect: () => Promise<void>;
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
  const sdkRef = useRef<{ account: Address; sdk: Promise<ZamaSDK> } | null>(null);

  useEffect(() => {
    installDevWallet();
    const eth = window.ethereum;
    if (!eth) return;
    setHasWallet(true);
    void eth.request({ method: 'eth_accounts' }).then((a) => setAccount((a as Address[])[0]));
    void eth.request({ method: 'eth_chainId' }).then((c) => setChainId(Number(c)));
    eth.on?.('accountsChanged', (a) => setAccount((a as Address[])[0]));
    eth.on?.('chainChanged', (c) => setChainId(Number(c)));
  }, []);

  const connect = useCallback(async () => {
    const eth = window.ethereum;
    if (!eth) throw new Error('No browser wallet found. Open this page in a wallet app, or install MetaMask.');
    const accounts = (await eth.request({ method: 'eth_requestAccounts' })) as Address[];
    setAccount(accounts[0]);
    setChainId(Number(await eth.request({ method: 'eth_chainId' })));
  }, []);

  const switchChain = useCallback(async () => {
    const eth = window.ethereum;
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
    if (!window.ethereum || !account) throw new Error('Connect your wallet first.');
    return createWalletClient({ account, chain, transport: custom(window.ethereum) });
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
      const make = async () => {
        const [{ ZamaSDK, indexedDBStorage }, { createConfig }, { web }, { bscTestnet: fheBscTestnet }] =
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
            storage: indexedDBStorage,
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
    () => ({ account, chainId, hasWallet, connect, switchChain, write, sdk }),
    [account, chainId, hasWallet, connect, switchChain, write, sdk],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useWallet() {
  const w = useContext(Ctx);
  if (!w) throw new Error('useWallet outside WalletProvider');
  return w;
}
