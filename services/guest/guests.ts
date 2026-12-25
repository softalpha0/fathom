// Who gets paid, and how to never pay anyone twice. No network and no HTTP here, so that guests.test.ts can test it.
//
// A payment is signed first, then written to disk, and only then sent. From then on the only thing ever sent for that
// wallet is that same signed transaction, which the chain accepts once. So a retry, a double tap, a restart or a lost
// reply can't pay twice. Payments go one at a time: the next is signed when the last one is in a block.
import type { Hex } from 'viem';

import type { GuestAnswer, GuestReport, Refusal } from '../../web/lib/guest-status.ts';
import { AMOUNT, CONFIRM_MS, DAY_MS, GAS, MAX_GAS_PRICE, MAX_WAITING, PER_ADDRESS } from './config.ts';
import type { Settings } from './settings.ts';
import type { Payment, Store } from './store.ts';

export interface Signed {
  raw: Hex;
  hash: Hex;
}
export interface Chain {
  balance: () => Promise<bigint>;
  gasPrice: () => Promise<bigint>;
  /** Transactions of the service's wallet that are in a block. */
  nonce: () => Promise<number>;
  /** True if the wallet has no tBNB, has sent nothing and is not a contract. */
  isNew: (address: Hex) => Promise<boolean>;
  sign: (to: Hex, nonce: number, gasPrice: bigint) => Promise<Signed>;
  /** An error says nothing about whether the transaction was accepted. */
  send: (raw: Hex) => Promise<void>;
  /** Undefined: not in a block, or the RPC has not seen it yet. */
  receipt: (hash: Hex) => Promise<'success' | 'reverted' | undefined>;
}
interface Options {
  chain: Chain;
  store: Store;
  settings: Settings;
  /** True while this copy holds the lock. */
  held: () => boolean;
  stopping: () => boolean;
  sleep: (ms: number) => Promise<void>;
  /** Never given an address, a hash or an error text: only the messages below. */
  log: (msg: string) => void;
  clock?: () => number;
  confirmMs?: number;
}

const refused = (why: Refusal): GuestAnswer => ({ state: 'refused', why });
const dateOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);
/** The nonce is used, but the transaction is not found: after this long it is given up. */
const GIVE_UP_MS = 30 * 60_000;

export function createGuests(o: Options) {
  const { chain, store, settings, log, clock = Date.now, confirmMs = CONFIRM_MS } = o;
  let balance: bigint | undefined;
  let price = 100_000_000n;
  let waiting = 0;
  let tail: Promise<unknown> = Promise.resolve();

  if (store.data.reset !== settings.reset) {
    store.change((d) => {
      d.day = { date: dateOf(clock()), count: 0 };
      d.reset = settings.reset;
    });
    log("GUEST_RESET changed: today's count starts again at 0");
  }

  const cost = () => AMOUNT + GAS * price;
  const canPay = () => (balance === undefined ? null : Number(balance / cost()));
  const today = () => (store.data.day.date === dateOf(clock()) ? store.data.day.count : 0);
  const visits = (network: string) =>
    store.data.visits.filter((v) => v.network === network && v.at > clock() - DAY_MS).length;
  const pending = () => Object.entries(store.data.paid).find(([, p]) => p?.state === 'sending')?.[0];
  const answerOf = (p: Payment): GuestAnswer =>
    p.state === 'failed' ? refused('used') : { state: p.state === 'sent' ? 'sent' : 'sending' };

  /** The limits that need no network. */
  const limit = (network: string): Refusal | undefined => {
    if (!settings.on) return 'off';
    if (today() >= settings.dailyLimit) return 'day-full';
    if (visits(network) >= PER_ADDRESS) return 'too-many';
    return undefined;
  };

  const maySend = () => o.held() && !o.stopping();

  /** Brings a recorded payment to its end: sends the same transaction again until it is in a block. False: not yet. */
  async function finish(address: string, ms: number): Promise<boolean> {
    const until = clock() + ms;
    for (;;) {
      const p = store.data.paid[address];
      if (p?.state !== 'sending') return true;
      const found = await chain.receipt(p.hash).catch(() => undefined);
      if (found) {
        store.change((d) => {
          d.paid[address] = { ...p, state: found === 'success' ? 'sent' : 'failed', raw: undefined };
        });
        log(found === 'success' ? `a guest was paid, ${today()} today` : 'a payment failed on chain; not repeated');
        balance = await chain.balance().catch(() => balance);
        return true;
      }
      if (p.raw && maySend()) await chain.send(p.raw).catch(() => undefined);
      const used = await chain.nonce().catch(() => p.nonce);
      if (used > p.nonce && clock() - p.at > GIVE_UP_MS) {
        store.change((d) => {
          d.paid[address] = { ...p, state: 'failed', raw: undefined };
        });
        log('a payment was not found, and another transaction has its number: not repeated');
        return true;
      }
      if (clock() >= until || o.stopping()) return false;
      await o.sleep(1_500);
    }
  }

  async function pay(address: Hex, network: string): Promise<GuestAnswer> {
    // Asked again here: another request may have been first while this one waited.
    const known = store.data.paid[address];
    if (known) return answerOf(known);
    const why = limit(network);
    if (why) return refused(why);
    if (!maySend()) return refused('unavailable');
    const other = pending();
    if (other && !(await finish(other, 5_000))) return refused('busy');

    let signed: Signed;
    let nonce: number;
    try {
      price = await chain.gasPrice();
      if (price > MAX_GAS_PRICE) return refused('unavailable');
      balance = await chain.balance();
      if (balance < cost()) return refused('empty');
      if (!(await chain.isNew(address))) return refused('used');
      nonce = Math.max(await chain.nonce(), store.data.next.nonce);
      signed = await chain.sign(address, nonce, price);
    } catch {
      log('the chain could not be read: nothing was sent');
      return refused('unavailable');
    }
    const late = limit(network); // midnight, or a setting, may have passed meanwhile
    if (late) return refused(late);
    if (!maySend()) return refused('unavailable');
    try {
      store.change((d) => {
        const at = clock();
        d.paid[address] = { state: 'sending', at, hash: signed.hash, nonce, raw: signed.raw };
        d.day = { date: dateOf(at), count: today() + 1 };
        d.visits.push({ network, at });
        d.next.nonce = nonce + 1;
      });
    } catch {
      log('the record could not be written: nothing was sent');
      return refused('unavailable');
    }
    await finish(address, confirmMs);
    const p = store.data.paid[address];
    return p ? answerOf(p) : refused('unavailable');
  }

  return {
    /** What is already known about a wallet, without a puzzle. It never pays. */
    known: (address: Hex): GuestAnswer | undefined => {
      const p = store.data.paid[address.toLowerCase()];
      return p && answerOf(p);
    },
    limit,
    /** Pays a wallet once, however often it is called. */
    ask(address: Hex, network: string): Promise<GuestAnswer> {
      if (waiting >= MAX_WAITING) return Promise.resolve(refused('busy'));
      waiting++;
      const mine = tail.then(() => pay(address.toLowerCase() as Hex, network)).finally(() => waiting--);
      tail = mine.catch(() => undefined);
      return mine;
    },
    /** Ends what a restart interrupted, deletes hashes older than a day, reads the balance. */
    async tick() {
      const run = tail.then(async () => {
        const old = clock() - DAY_MS;
        if (store.data.visits.some((v) => v.at <= old))
          store.change((d) => {
            d.visits = d.visits.filter((v) => v.at > old);
          });
        const p = pending();
        if (p) await finish(p, 10_000);
        balance = await chain.balance().catch(() => balance);
        price = await chain.gasPrice().catch(() => price);
      });
      tail = run.catch(() => undefined);
      return run;
    },
    counts: (): Pick<GuestReport, 'on' | 'guestsToday' | 'guestsLeftToday' | 'guestsBalanceCanPay'> => ({
      on: settings.on,
      guestsToday: today(),
      guestsLeftToday: Math.max(0, settings.dailyLimit - today()),
      guestsBalanceCanPay: canPay(),
    }),
    /** Resolves when everything started so far has ended. */
    idle: () => tail.then(() => undefined),
  };
}
export type Guests = ReturnType<typeof createGuests>;
