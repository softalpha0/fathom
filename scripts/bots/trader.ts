// The bot's work, without the chain or the relayer, so that both can be replaced in tests (test/bots/trader.ts).
//
// round() is the trading loop's turn: settle, answer orders, then make one deposit if one is ready. It is the only
// place that sends transactions, one after the other, so a deposit never shares a moment with trading. It never waits
// for Zama's relayer.
//
// background() is everything that does wait for the relayer: encrypting the next orders, and checking the balance. It
// only reads. Each of the two runs one at a time, is cancelled at a time limit, and is cancelled when the bot stops.
// On 24 Dec 2026 Zama's testnet stopped decrypting new values, and a balance check inside the loop stopped the bot.
import type { Address, Hex } from 'viem';

import type { BotReport } from '../../web/lib/bot-status.ts';
import { Stopping } from './lifecycle.ts';

export type Asset = 'base' | 'quote';
export const ASSETS = ['base', 'quote'] as const;
export interface Batch {
  settled: boolean;
  buys: bigint[];
  sells: bigint[];
}

/** The chain. Never the relayer. */
export interface Chain {
  now: () => Promise<bigint>;
  gas: () => Promise<bigint>;
  currentBatch: () => Promise<bigint>;
  closesAt: (batch: bigint) => Promise<bigint>;
  batch: (batch: bigint) => Promise<Batch>;
  trader: (order: bigint) => Promise<Address>;
  hasOrdered: (batch: bigint, isBuy: boolean) => Promise<boolean>;
  settle: (batch: bigint, label: string) => Promise<void>;
  place: (isBuy: boolean, encrypted: unknown, label: string) => Promise<{ batch: bigint; id: bigint }>;
  /** The handle of the bot's vault balance. Zero: it never had one. */
  balanceHandle: (asset: Asset) => Promise<Hex>;
  deposit: (asset: Asset, amount: bigint, encrypted: unknown) => Promise<void>;
}
/** Zama's relayer: it may answer late, with an error, or never. */
export interface Relayer {
  encryptOrder: (isBuy: boolean, signal: AbortSignal) => Promise<unknown>;
  decryptBalance: (handle: Hex, signal: AbortSignal) => Promise<bigint>;
  encryptDeposit: (amount: bigint, signal: AbortSignal) => Promise<unknown>;
}

const LOOKBACK = BigInt(process.env.BOT_LOOKBACK ?? 24); // closed batches checked for settlement: 2 hours
const MIN_LEFT = 45n; // seconds left in a batch to still place a counter-order
export const LOW = { base: 1_000_000n, quote: 1_000_000_000n }; // top up below 1 cWBNBMock / 1,000 cUSDCMock
export const TOP_UP = { base: 3_000_000n, quote: 3_000_000_000n };
export const MIN_TBNB = 10n ** 16n; // 0.01
const NAMES = { base: 'cWBNBMock', quote: 'cUSDCMock' };

export const TIMES = {
  /** After a balance check, good or bad, the next one waits this long. */
  checkEveryMs: 15 * 60_000,
  /** One balance check. The relayer's own "not ready" answer takes about 97 s for one value (24 Dec 2026). */
  checkLimitMs: 4 * 60_000,
  encryptLimitMs: 2 * 60_000,
  encryptRetryMs: 30_000,
};

interface Options {
  me: string;
  chain: Chain;
  relayer: Relayer;
  live: Omit<BotReport, 'now' | 'usage'>;
  log: (msg: string) => void;
  stopping: () => boolean;
  times?: typeof TIMES;
}

const reason = (e: unknown) =>
  ((e as { shortMessage?: string }).shortMessage ?? (e instanceof Error ? e.message : String(e))).split('\n')[0];

export function createTrader({ me, chain, relayer, live, log, stopping, times = TIMES }: Options) {
  const stop = new AbortController();

  /** Runs `f` until it ends, the limit passes or the bot stops, whichever is first, even if `f` ignores the signal. */
  async function limited<T>(ms: number, f: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const own = new AbortController();
    const cancel = (why: Error) => {
      own.abort(why);
    };
    const timer = setTimeout(() => {
      cancel(new Error(`no answer from Zama's relayer in ${Math.round(ms / 1000)} s`));
    }, ms);
    const onStop = () => {
      cancel(new Stopping());
    };
    stop.signal.addEventListener('abort', onStop, { once: true });
    if (stop.signal.aborted) onStop();
    try {
      return await new Promise<T>((resolve, reject) => {
        const aborted = () => {
          reject(own.signal.reason as Error);
        };
        if (own.signal.aborted) {
          aborted();
          return;
        }
        own.signal.addEventListener('abort', aborted, { once: true });
        f(own.signal).then(resolve, reject);
      });
    } finally {
      clearTimeout(timer);
      stop.signal.removeEventListener('abort', onStop);
    }
  }

  // ------------------------------------------------------------- the loop's turn

  async function settleClosed() {
    const current = await chain.currentBatch();
    for (let b = current - 1n; b >= 0n && b >= current - LOOKBACK && !stopping(); b--) {
      const { settled, buys, sells } = await chain.batch(b);
      if (settled || buys.length + sells.length === 0) continue;
      const label = `settle batch ${b} (${buys.length} buys, ${sells.length} sells)`;
      try {
        await chain.settle(b, label);
        live.lastSettled = { batch: b.toString(), at: new Date().toISOString() };
        log(`settled batch ${b}`);
      } catch (e) {
        // Sending simulates first, so a refusal (for example PriceOutsideLadder) costs no gas: log it and go on.
        log(`skip ${label}: ${reason(e)}`);
      }
    }
  }

  // Orders are encrypted ahead of time: encryption takes longer than a batch's last minute.
  const ready: { buy?: unknown; sell?: unknown } = {};

  async function counterOrders() {
    const batch = await chain.currentBatch();
    const left = (await chain.closesAt(batch)) - (await chain.now());
    const { buys, sells } = await chain.batch(batch);
    // Someone else buys: the bot sells, and the other way round.
    for (const [theirs, isBuy] of [
      [buys, false],
      [sells, true],
    ] as const) {
      const traders = await Promise.all(theirs.map((id) => chain.trader(id)));
      if (!traders.some((t) => t.toLowerCase() !== me.toLowerCase())) continue;
      if (await chain.hasOrdered(batch, isBuy)) continue;
      const side = isBuy ? 'buy' : 'sell';
      if (left < MIN_LEFT) {
        log(`batch ${batch}: ${left} s left, too late for a counter-order`);
        continue;
      }
      const order = ready[side];
      if (order === undefined) {
        log(`batch ${batch}: the ${side} order is still being encrypted, trying again on the next poll`);
        continue;
      }
      ready[side] = undefined; // whatever happens now, it is not sent twice
      try {
        const placed = await chain.place(isBuy, order, `counter-order: ${side} in batch ${batch}`);
        live.lastOrder = { batch: placed.batch.toString(), at: new Date().toISOString() };
        log(`batch ${placed.batch}: ${side} order ${placed.id} placed`);
      } catch (e) {
        log(`counter-order refused: ${reason(e)}`);
      }
    }
  }

  /** Low balances the last check found, each with its encrypted amount. Made by the check, spent by the loop. */
  const deposits: { asset: Asset; amount: bigint; encrypted: unknown }[] = [];

  /** One token per round, so that trading gets its turn in between. */
  async function depositOne() {
    const next = deposits.shift();
    if (!next || stopping()) return;
    try {
      await chain.deposit(next.asset, next.amount, next.encrypted);
      log(`deposited ${next.amount} ${NAMES[next.asset]}`);
    } catch (e) {
      log(`deposit of ${NAMES[next.asset]} not finished: ${reason(e)}; looking again at the next balance check`);
    }
  }

  // ---------------------------------------------------------- beside the loop

  async function encryptOrders() {
    for (const [side, isBuy] of [
      ['buy', true],
      ['sell', false],
    ] as const)
      ready[side] ??= await limited(times.encryptLimitMs, (signal) => relayer.encryptOrder(isBuy, signal));
  }

  async function checkBalance() {
    await limited(times.checkLimitMs, async (signal) => {
      // First know every balance, then plan. A balance that can't be read throws: nothing is deposited on a guess.
      const balances: [Asset, bigint][] = [];
      for (const asset of ASSETS) {
        const handle = await chain.balanceHandle(asset);
        balances.push([asset, BigInt(handle) === 0n ? 0n : await relayer.decryptBalance(handle, signal)]);
        signal.throwIfAborted(); // given up while it was waiting: an answer that comes later counts for nothing
      }
      live.balanceReadAt = new Date().toISOString();
      const planned: typeof deposits = [];
      for (const [asset, balance] of balances) {
        if (balance >= LOW[asset]) continue;
        const amount = TOP_UP[asset];
        log(`${NAMES[asset]} vault balance ${balance} is low: depositing ${amount}`);
        planned.push({ asset, amount, encrypted: await relayer.encryptDeposit(amount, signal) });
        signal.throwIfAborted();
      }
      deposits.push(...planned);
    });
  }

  /** At most one run at a time; the next one is due after `every`, or after `retry` if it failed. */
  const job = (f: () => Promise<void>, failed: string, every: number, retry: number) => {
    let running: Promise<void> | undefined;
    let due = 0;
    return (now = false) => {
      if (running) return running;
      if (stopping() || (!now && Date.now() < due)) return Promise.resolve();
      running = f()
        .then(
          () => {
            due = Date.now() + every;
          },
          (e: unknown) => {
            due = Date.now() + retry;
            if (!stopping()) log(`${failed}: ${reason(e)}`);
          },
        )
        .finally(() => {
          running = undefined;
        });
      return running;
    };
  };
  const minutes = Math.round(times.checkEveryMs / 60_000);
  const encrypting = job(encryptOrders, 'orders not encrypted', 0, times.encryptRetryMs);
  const checking = job(
    checkBalance,
    `balance not read, so no top-up; next try in ${minutes} minutes`,
    times.checkEveryMs,
    times.checkEveryMs,
  );

  return {
    /** Settles, answers, and makes one deposit if one is ready. Throws if the chain can't be read. */
    async round() {
      await settleClosed();
      await counterOrders();
      await depositOne();
    },
    /** Low gas is logged and shown on /status. It needs the chain only. */
    async checkGas() {
      const tbnb = await chain.gas();
      live.hasGas = tbnb >= MIN_TBNB;
      if (tbnb < MIN_TBNB) log(`LOW tBNB: ${Number(tbnb) / 1e18} (needs at least ${Number(MIN_TBNB) / 1e18})`);
    },
    encryptOrders: encrypting,
    /** Skipped while a deposit from the last check is still to be made: it would find the same low balance. */
    checkBalance: () => (deposits.length > 0 ? Promise.resolve() : checking()),
    /** Starts what is due. The loop does not wait for it. */
    background() {
      void this.encryptOrders();
      void this.checkBalance();
    },
    depositsLeft: () => deposits.length,
    depositOne,
    /** Cancels what runs beside the loop. It only reads, so nothing is left half done. */
    cancel: () => {
      stop.abort();
    },
  };
}
