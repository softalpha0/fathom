'use client';

// Which market the trade components work on. The default is the BNB market, so the Trade page says nothing about it.
// The Meme page wraps the same components in VenueContext with MEME.
import type { Abi, Address } from 'viem';
import { createContext, useContext } from 'react';

import meme from '@/generated/meme.json';

import { type Asset, FEED, feedAbi, fmt, MARKET, marketAbi, parseAmount, TOKENS, VAULT } from './config';
import { DEFAULT_DEPOSIT, DEFAULT_DEPOSIT_ASSET, DEFAULT_ORDER } from './defaults';
import { LATE_UNDER } from './late';
import { MEME_DEFAULTS, MIN_UNITS, priceText, TOKENS_PER_UNIT, tokensText, unitsOf } from './meme-rules';

export interface Venue {
  market: Address;
  vault: Address;
  feed: Address;
  marketAbi: Abi;
  feedAbi: Abi;
  tokens: Record<
    Asset,
    {
      symbol: string;
      underlyingSymbol: string;
      wrapper: Address;
      underlying: Address;
      /** Smallest units of the token in one encrypted unit. */
      rate: bigint;
      /** Free to mint. If not, a deposit needs tokens the wallet already holds. */
      mintable: boolean;
    }
  >;
  /** The smallest order, in encrypted units. */
  minSize: bigint;
  /** An encrypted amount as the page shows it, without the symbol. */
  amount: (asset: Asset, units: bigint) => string;
  parse: (asset: Asset, text: string) => bigint;
  /** A price of the contract, in dollars. */
  price: (price: bigint) => string;
  per: string;
  defaults: { deposit: Record<Asset, string>; depositAsset: Asset; order: { isBuy: boolean; size: string } };
  /** Who normally takes the other side, and the seconds left under which it may not have time to. */
  other: { name: string; lateUnder: bigint };
  /** Only on the meme market: the wallet that created the token. Its fills are public. */
  creator?: Address;
}

const quote = { ...TOKENS.quote, rate: 1n, mintable: true };

export const BNB: Venue = {
  market: MARKET,
  vault: VAULT,
  feed: FEED,
  marketAbi,
  feedAbi: feedAbi as unknown as Abi,
  tokens: { base: { ...TOKENS.base, rate: 10n ** 12n, mintable: true }, quote },
  minSize: 1000n, // FathomMarket.MIN_SIZE: 0.001 cWBNBMock; below it the order counts as 0
  amount: (_, units) => fmt(units),
  parse: (_, text) => parseAmount(text),
  price: (p) => `$${p}`,
  per: 'per BNB',
  defaults: { deposit: DEFAULT_DEPOSIT, depositAsset: DEFAULT_DEPOSIT_ASSET, order: DEFAULT_ORDER },
  other: { name: 'demo bot', lateUnder: LATE_UNDER.bnb },
};

export const MEME: Venue = {
  market: meme.market as Address,
  vault: meme.vault as Address,
  feed: meme.feed as Address,
  marketAbi: meme.abi.market as Abi,
  feedAbi: meme.abi.feed as Abi,
  tokens: {
    base: {
      symbol: 'FTMEME',
      underlyingSymbol: 'FTMEME',
      wrapper: meme.wrapper as Address,
      underlying: meme.token as Address,
      rate: TOKENS_PER_UNIT * 10n ** 18n,
      mintable: false,
    },
    quote,
  },
  minSize: MIN_UNITS,
  amount: (asset, units) => (asset === 'base' ? tokensText(units) : fmt(units)),
  parse: (asset, text) => (asset === 'base' ? unitsOf(text) : parseAmount(text)),
  price: priceText,
  per: 'per 1 million FTMEME',
  defaults: MEME_DEFAULTS,
  other: { name: 'market service', lateUnder: LATE_UNDER.meme },
  creator: meme.creator as Address,
};

export const VenueContext = createContext<Venue>(BNB);
export const useVenue = () => useContext(VenueContext);
