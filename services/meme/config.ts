// The Four.meme market service's public facts and limits. Nothing here is secret.
import { readFileSync } from 'node:fs';

import type { Address } from 'viem';

/** The service's own wallet, once the owner has created it (new-wallet.ts). Empty: the service refuses to run. */
export const SERVICE_ADDRESS = '' as string;

export const POLL_MS = 10_000;
/** One request to Zama's relayer. Its own "not ready" answer took about 97 s on 24 Dec 2026. */
export const RELAYER_LIMIT_MS = 2 * 60_000;
/** update() is due this many seconds after the last observation. The gap must stay under 30 minutes. */
export const UPDATE_EVERY = 12n * 60n;
export const LOOKBACK = 24n; // closed batches checked for settlement: 2 hours
export const MIN_LEFT = 20n; // seconds left in a batch to still answer an order; the answer is encrypted ahead
/** One encrypted unit is this much of the token's smallest unit: 200,000 FTMEME. Checked against the wrapper. */
export const RATE = 200_000n * 10n ** 18n;
export const SIZE = 500n; // units per answer: 100,000,000 FTMEME
export const BUY_TICK = 255; // a buy above the top tick is always eligible
export const SELL_TICK = 0; // a sell at tick 0 is always eligible
/** Vault balances. base: units of 200,000 FTMEME; quote: millionths of a cUSDCMock. */
export const LOW = { base: 1_000n, quote: 50_000_000n };
export const TOP_UP = { base: 5_000n, quote: 500_000_000n };
/** Below this the service only calls update(), which matters most: 0.01 tBNB is over 1,000 calls at 0.1 gwei. */
export const RESERVE = 10n ** 16n;

const json = (name: string) =>
  JSON.parse(readFileSync(new URL(`../../evidence/data/fourmeme/${name}.json`, import.meta.url), 'utf8')) as unknown;
const deployment = json('deployment') as {
  deployer: Address;
  contracts: Record<'MemeWrapper' | 'MemePriceFeed' | 'FathomVault' | 'FathomMemeMarket', Address>;
};
const launch = json('launch') as { token: { creator: Address; secondWallet: Address }; contracts: { FTMEME: Address } };

export const CONTRACTS = { ...deployment.contracts, FTMEME: launch.contracts.FTMEME };
export const DEPLOYER = deployment.deployer;
export const CREATOR = launch.token.creator;
