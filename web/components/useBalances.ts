'use client';

// The wallet's two encrypted balances in the vault, shared by the order form and the balance table.
import type { Hex } from 'viem';
import { useCallback, useEffect, useReducer, useRef, useState } from 'react';

import { type Asset, publicClient, vaultAbi } from '@/lib/config';
import { DECRYPTING, decryptHandles } from '@/lib/fhe';
import { type Funding, fundingOf } from '@/lib/funding';
import { BNB, type Venue } from '@/lib/venue';
import { useWallet } from '@/lib/wallet';

export const ASSETS: Asset[] = ['base', 'quote'];
type Handles = Record<Asset, Hex>;

/** A deposit that just finished: the order form shows it and comes into view. */
export interface Arrival {
  asset: Asset;
  text: string;
  txs: { label: string; hash: string }[];
}

export interface Balances {
  handles?: Handles;
  /** Decrypted on this page. A new handle means a new value, so the old one is not shown for it. */
  clear: (asset: Asset) => bigint | undefined;
  /** What is known now. `least`: what the smallest order locks. */
  funding: (asset: Asset, least: bigint) => Funding;
  /** The same, read from the chain again. */
  check: (asset: Asset, least: bigint) => Promise<Funding>;
  decrypt: (step: (s: string) => void) => Promise<string>;
  /** A deposit was confirmed. */
  deposited: (asset: Asset) => void;
  arrival?: Arrival;
  setArrival: (a?: Arrival) => void;
}

export function useBalances(refreshKey: number, v: Venue = BNB): Balances {
  const { account, sdk } = useWallet();
  const [state, setState] = useState<{ of: string; handles: Handles }>();
  const [arrived, setArrived] = useState<{ of?: string; arrival: Arrival }>();
  const values = useRef(new Map<Hex, bigint>()); // by handle
  const deposits = useRef(new Set<string>()); // by wallet and token
  const [, redraw] = useReducer((n: number) => n + 1, 0);

  const load = useCallback(async () => {
    if (!account) throw new Error('Connect your wallet first.');
    const [base, quote] = (await publicClient.multicall({
      contracts: ASSETS.map((a) => ({
        address: v.vault,
        abi: vaultAbi,
        functionName: 'balanceOf',
        args: [account, v.tokens[a].wrapper],
      })),
      allowFailure: false,
    })) as Hex[];
    const handles = { base, quote };
    setState({ of: account, handles });
    return handles;
  }, [account, v]);

  // Settlement changes the balance without a click here, so look again now and then; sooner if nothing was read yet.
  const read = state !== undefined && state.of === account;
  useEffect(() => {
    if (!account) return;
    const look = () => void load().catch(() => undefined); // the next look tries again
    look();
    const poll = setInterval(look, read ? 15_000 : 3_000);
    return () => clearInterval(poll);
  }, [account, load, read, refreshKey]);

  const handles = read ? state.handles : undefined;
  const fundingWith = (h: Handles | undefined, asset: Asset, least: bigint) =>
    fundingOf({
      handle: h?.[asset],
      deposited: deposits.current.has(`${account} ${asset}`),
      clear: h && values.current.get(h[asset]),
      least,
    });

  return {
    handles,
    clear: (asset) => handles && values.current.get(handles[asset]),
    funding: (asset, least) => fundingWith(handles, asset, least),
    check: async (asset, least) => fundingWith(await load(), asset, least),
    decrypt: async (step) => {
      step(DECRYPTING);
      const now = await load(); // the balance may have changed since the last look
      const out = await decryptHandles(
        await sdk(),
        'balance',
        ASSETS.map((a) => ({ handle: now[a], contract: v.vault })),
      );
      for (const [handle, value] of out) values.current.set(handle, value);
      redraw();
      return 'Decrypted in your browser.';
    },
    deposited: (asset) => {
      deposits.current.add(`${account} ${asset}`);
      // Until the new handle is read, the old value must not be taken for the balance.
      if (handles) values.current.delete(handles[asset]);
      redraw();
    },
    arrival: arrived?.of === account ? arrived?.arrival : undefined,
    setArrival: (arrival) => setArrived(arrival && { of: account, arrival }),
  };
}
