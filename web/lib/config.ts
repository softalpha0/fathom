// Public values only. Addresses and ABIs come from web/generated/fathom.json, which `pnpm web:data` writes from the
// repo's deployment record; the RPC URL can be overridden with a public NEXT_PUBLIC_ variable.
import type { Abi, Address, EIP1193Provider } from 'viem';
import { createPublicClient, http } from 'viem';
import { bscTestnet } from 'viem/chains';

import fathom from '@/generated/fathom.json';

import { PRIMARY_RPC, rpcFallback } from './rpc';

export const RPC_URL = process.env.NEXT_PUBLIC_BSC_TESTNET_RPC_URL || PRIMARY_RPC;
export const REPO_URL = process.env.NEXT_PUBLIC_REPO_URL || 'https://github.com/softalpha0/fathom';
/** The live site, for absolute links in share cards. */
export const SITE_URL = 'https://fathom-ten-xi.vercel.app/';
export const EXPLORER = 'https://testnet.bscscan.com';
export const FAUCET_URL = 'https://www.bnbchain.org/en/testnet-faucet';

export const chain = bscTestnet;
const rpc = rpcFallback(RPC_URL);
/** RPC_URL, then the fallback; the one that answers is kept (lib/rpc.ts). */
export const transport = http(RPC_URL, { retryCount: 3, timeout: 20_000, fetchFn: rpc.fetchFn });
export const rpcUrls = rpc.ordered;
export const publicClient = createPublicClient({ chain, transport });
/** The same RPCs as an EIP-1193 provider, for the Zama SDK. Its encryption worker sends its reads through it. */
export const rpcProvider = {
  request: publicClient.request,
  on: () => undefined,
  removeListener: () => undefined,
} as unknown as EIP1193Provider;

export const VAULT = fathom.vault as Address;
export const MARKET = fathom.market as Address;
export const FEED = fathom.feed as Address;
export const vaultAbi = fathom.abi.vault as Abi;
export const marketAbi = fathom.abi.market as Abi;
export const wrapperAbi = fathom.abi.wrapper as Abi;
export const erc20Abi = fathom.abi.erc20 as Abi;

export type Asset = 'base' | 'quote';
export const TOKENS = {
  base: {
    ...fathom.tokens.base,
    wrapper: fathom.tokens.base.wrapper as Address,
    underlying: fathom.tokens.base.underlying as Address,
  },
  quote: {
    ...fathom.tokens.quote,
    wrapper: fathom.tokens.quote.wrapper as Address,
    underlying: fathom.tokens.quote.underlying as Address,
  },
} as const;

/** Encrypted amounts use 6 decimals. */
export const UNIT = 1_000_000n;

export const feedAbi = [
  {
    name: 'latestRoundData',
    type: 'function',
    stateMutability: 'view',
    inputs: [],
    outputs: [
      { name: 'roundId', type: 'uint80' },
      { name: 'answer', type: 'int256' },
      { name: 'startedAt', type: 'uint256' },
      { name: 'updatedAt', type: 'uint256' },
      { name: 'answeredInRound', type: 'uint80' },
    ],
  },
] as const;

export const txUrl = (hash: string) => `${EXPLORER}/tx/${hash}`;
export const addressUrl = (a: string) => `${EXPLORER}/address/${a}`;
export const short = (h: string, n = 6) => (h.length > 2 * n + 2 ? `${h.slice(0, n + 2)}…${h.slice(-n)}` : h);

/** 1234567n → "1.234567"; trailing zeros dropped. */
export function fmt(amount: bigint, decimals = 6): string {
  const neg = amount < 0n;
  const v = neg ? -amount : amount;
  const s = v.toString().padStart(decimals + 1, '0');
  const whole = s.slice(0, -decimals);
  const frac = s.slice(-decimals).replace(/0+$/, '');
  return `${neg ? '-' : ''}${whole}${frac ? `.${frac}` : ''}`;
}

/** "1.5" → 1500000n (6 decimals). Throws on anything that is not a plain positive decimal. */
export function parseAmount(text: string, decimals = 6): bigint {
  const t = text.trim();
  if (!/^\d+(\.\d+)?$/.test(t)) throw new Error('Enter a number, like 0.5');
  const [w, f = ''] = t.split('.');
  if (f.length > decimals) throw new Error(`At most ${decimals} decimal places`);
  return BigInt(w) * 10n ** BigInt(decimals) + BigInt(f.padEnd(decimals, '0'));
}
