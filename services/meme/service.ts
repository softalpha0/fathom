// What the service does, without the chain or the relayer, so that it can be tested with neither (service.test.ts).
//
// The one rule: pass() never waits for Zama's relayer. It only reads the chain and sends transactions. Encrypting
// answers ahead of time and reading the service's own balances wait for the relayer, so they run beside it, in
// background(). While the relayer is slow or down, update() and settle go on, and so do answers already encrypted.
import type { Hex } from 'viem';

import { LOOKBACK, LOW, MIN_LEFT, RELAYER_LIMIT_MS, RESERVE, SIZE, TOP_UP, UPDATE_EVERY } from './config.ts';
import type { Live } from './status.ts';

export type Asset = 'base' | 'quote';
export interface OrderInfo {
  trader: string;
  cancelled: boolean;
}
export interface Batch {
  settled: boolean;
  buys: bigint[];
  sells: bigint[];
}

/** Answers from the chain, and transactions. Never the relayer. */
export interface Chain {
  now: () => Promise<bigint>;
  gas: () => Promise<bigint>;
  lastObservationAt: () => Promise<bigint>;
  currentBatch: () => Promise<bigint>;
  closesAt: (batch: bigint) => Promise<bigint>;
  batch: (batch: bigint) => Promise<Batch>;
  order: (id: bigint) => Promise<OrderInfo>;
  hasOrdered: (batch: bigint, isBuy: boolean) => Promise<boolean>;
  update: () => Promise<void>;
  settle: (batch: bigint) => Promise<void>;
  /** The batch the order landed in. */
  place: (isBuy: boolean, encrypted: unknown) => Promise<bigint>;
  /** The handle of the service's vault balance. Zero: never deposited. */
  balanceHandle: (asset: Asset) => Promise<Hex>;
  /** Whole encrypted units the wallet could still wrap. USDCMock can be minted, so there is no limit on it. */
  depositable: (asset: Asset) => Promise<bigint>;
  deposit: (asset: Asset, amount: bigint, encrypted: unknown) => Promise<void>;
}
/** Zama's relayer. It may answer late, with an error, or never: each request has a time limit. It sends nothing. */
export interface Relayer {
  encryptAnswer: (isBuy: boolean, signal: AbortSignal) => Promise<unknown>;
  decryptBalance: (handle: Hex, signal: AbortSignal) => Promise<bigint>;
  encryptDeposit: (amount: bigint, signal: AbortSignal) => Promise<unknown>;
}

interface Options {
  me: string;
  chain: Chain;
  relayer: Relayer;
  live: Live;
  log: (msg: string) => void;
  stopping: () => boolean;
  clock?: () => number;
  relayerLimitMs?: number;
}

const reason = (e: unknown) =>
  ((e as { shortMessage?: string }).shortMessage ?? (e instanceof Error ? e.message : String(e))).split('\n')[0];

/** Gives up on `f` when the limit passes, even if `f` ignores the signal. */
async function limited<T>(ms: number, f: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const own = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const why = new Error(`no answer from Zama's relayer in ${Math.round(ms / 1000)} s`);
      reject(why);
      own.abort(why);
    }, ms);
  });
  try {
    return await Promise.race([f(own.signal), late]);
  } finally {
    clearTimeout(timer);
  }
}

export function createService({
  me,
  chain,
  relayer,
  live,
  log,
  stopping,
  clock = Date.now,
  relayerLimitMs = RELAYER_LIMIT_MS,
}: Options) {
  const at = () => new Date(clock()).toISOString();
  /** The same refusal comes back on every poll (a batch whose price left its ladder): say it once. */
  const last = new Map<string, string>();
  const once = (what: string, msg: string) => {
    if (last.get(what) === msg) return;
    last.set(what, msg);
    log(`${what}: ${msg}`);
  };

  async function keepFeed() {
    const age = (await chain.now()) - (await chain.lastObservationAt());
    if (age < UPDATE_EVERY) return;
    await chain.update();
    live.lastUpdate = { at: at() };
    log(`update() after ${age} s`);
  }

  async function settleClosed() {
    const current = await chain.currentBatch();
    for (let b = current - 1n; b >= 0n && b >= current - LOOKBACK && !stopping(); b--) {
      const { settled, buys, sells } = await chain.batch(b);
      if (settled || buys.length + sells.length === 0) continue;
      try {
        await chain.settle(b);
        live.lastSettled = { batch: b.toString(), at: at() };
        log(`settled batch ${b} (${buys.length} buys, ${sells.length} sells)`);
      } catch (e) {
        once(`batch ${b} not settled`, reason(e)); // the others may still settle
      }
    }
  }

  const ready: { buy?: unknown; sell?: unknown } = {};
  const sideOf = (isBuy: boolean) => (isBuy ? 'buy' : 'sell');

  async function answerOrders() {
    const batch = await chain.currentBatch();
    const { buys, sells } = await chain.batch(batch);
    // Someone else buys: the service sells, and the other way round.
    for (const [theirs, isBuy] of [
      [buys, false],
      [sells, true],
    ] as const) {
      const side = sideOf(isBuy);
      const orders = await Promise.all(theirs.map((id) => chain.order(id)));
      if (!orders.some((o) => !o.cancelled && o.trader.toLowerCase() !== me.toLowerCase())) continue;
      if (await chain.hasOrdered(batch, isBuy)) continue;
      if ((await chain.closesAt(batch)) - (await chain.now()) < MIN_LEFT) {
        once(`no ${side} in batch ${batch}`, 'too late');
        continue;
      }
      if (ready[side] === undefined) {
        once(`no ${side} in batch ${batch} yet`, 'it is still being encrypted');
        continue;
      }
      const encrypted = ready[side];
      ready[side] = undefined; // never sent twice, whatever happens to this one
      try {
        const placed = await chain.place(isBuy, encrypted);
        live.lastOrder = { batch: placed.toString(), at: at() };
        log(`batch ${placed}: ${side} order placed`);
      } catch (e) {
        once(`no ${side} in batch ${batch}`, reason(e));
      }
    }
  }

  /** One round. False if a part of it failed; the others still ran. */
  async function pass() {
    let ok = true as boolean;
    const part = async (what: string, f: () => Promise<void>) => {
      if (stopping()) return;
      try {
        await f();
        last.delete(what);
      } catch (e) {
        ok = false;
        once(what, reason(e));
      }
    };
    await part('update failed', keepFeed);
    await part('balance not read', async () => {
      const gas = await chain.gas();
      live.hasGas = gas >= RESERVE;
      if (!live.hasGas) once('low tBNB', 'only update() goes on, until the wallet is funded');
      else last.delete('low tBNB');
    });
    if (live.hasGas) {
      await part('settling failed', settleClosed);
      await part('answering failed', answerOrders);
    }
    if (ok && !stopping()) live.lastPollAt = at();
    return ok;
  }

  async function prepare() {
    for (const isBuy of [true, false])
      ready[sideOf(isBuy)] ??= await limited(relayerLimitMs, (signal) => relayer.encryptAnswer(isBuy, signal));
  }

  async function topUp() {
    if (!live.hasGas) return;
    // Of both balances together: one that can be read does not hide one that can't.
    const reads: boolean[] = [];
    const readable = (ok: boolean) => {
      reads.push(ok);
      live.decryption = reads.includes(false) ? 'failing' : 'ok';
    };
    for (const asset of ['base', 'quote'] as const) {
      const handle = await chain.balanceHandle(asset);
      let balance = 0n;
      if (BigInt(handle) !== 0n)
        try {
          balance = await limited(relayerLimitMs, (signal) => relayer.decryptBalance(handle, signal));
          readable(true);
        } catch (e) {
          // Not known, so no deposit. Answers go on: one the balance does not cover shrinks, on chain, by itself.
          readable(false);
          once(`${asset} balance not read`, reason(e));
          continue;
        }
      if (balance >= LOW[asset]) continue;
      const amount = [TOP_UP[asset], await chain.depositable(asset)].reduce((a, b) => (a < b ? a : b));
      if (amount < SIZE) {
        once(`${asset} balance is low`, 'the wallet has nothing left to deposit');
        continue;
      }
      // Encrypted first: if the relayer is down, nothing has been wrapped yet.
      const encrypted = await limited(relayerLimitMs, (signal) => relayer.encryptDeposit(amount, signal));
      if (stopping()) return;
      await chain.deposit(asset, amount, encrypted);
      log(`deposited ${amount} units (${asset})`);
    }
  }

  /** At most one run at a time; the next is due after `every`, or after `retry` if it failed. */
  const job = (what: string, f: () => Promise<void>, every: number, retry: number) => {
    let running: Promise<void> | undefined;
    let due = 0;
    return () => {
      if (!running && clock() >= due && !stopping())
        running = f()
          .then(
            () => {
              due = clock() + every;
              last.delete(what);
            },
            (e: unknown) => {
              due = clock() + retry;
              if (!stopping()) once(what, reason(e));
            },
          )
          .finally(() => {
            running = undefined;
          });
      return running ?? Promise.resolve();
    };
  };
  const prepareJob = job('encrypting answers failed', prepare, 0, 30_000);
  const topUpJob = job('topping up failed', topUp, 15 * 60_000, 5 * 60_000);

  return {
    pass,
    /** Starts what is due. The loop does not wait for it; tests do. */
    background: () => Promise.all([prepareJob(), topUpJob()]).then(() => undefined),
  };
}

/** One transaction at a time, in order: the round and the background jobs share one wallet and its nonce. */
export function serial() {
  let tail: Promise<unknown> = Promise.resolve();
  return {
    wrap:
      <A extends unknown[], R>(f: (...args: A) => Promise<R>) =>
      (...args: A): Promise<R> => {
        const run = tail.then(() => f(...args));
        tail = run.catch(() => undefined);
        return run;
      },
    /** Resolves when everything asked for so far has ended. */
    idle: () => tail.then(() => undefined),
  };
}
