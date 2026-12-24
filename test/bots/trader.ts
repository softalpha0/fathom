// The demo bot's trading against a relayer that fails in the ways Zama's testnet has. Whatever it does, the bot must
// settle and place orders. No network, no key, no transaction.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import type { Hex } from 'viem';

import { type Chain, createTrader, LOW, type Relayer, TOP_UP } from '../../scripts/bots/trader.ts';
import { BOT_ADDRESS, BOT_SERVICE, type BotReport, isPolling } from '../../web/lib/bot-status.ts';

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const VISITOR = '0xB5fC593d55dEa616962DC4A8F6510F5fFD39609F';
const HANDLE: Hex = `0x${'1'.repeat(64)}`;
const NEVER = () => new Promise<never>(() => undefined);
// Word for word what the relayer answered on 24 Dec 2026.
const NOT_READY = () =>
  Promise.reject(
    new Error(
      'User decryption: Relayer API error [readiness_check_timed_out]: Ciphertext not ready for decryption on the gateway chain',
    ),
  );
const times = { checkEveryMs: 300, checkLimitMs: 80, encryptLimitMs: 80, encryptRetryMs: 30 };

/** A market where a visitor buys in every batch. `next()` closes the batch and opens another. */
function world() {
  const w = {
    current: 5n,
    settled: new Set<bigint>(),
    placed: new Map<bigint, string[]>(),
    sent: [] as string[],
    logged: [] as string[],
    handle: HANDLE,
    decrypts: 0,
    decrypting: 0,
    most: { decrypting: 0, sending: 0 },
    stopping: false,
  };
  let sending = 0;
  /** A transaction that takes a moment; two at once would show in w.most.sending. */
  const send = async (what: string) => {
    w.most.sending = Math.max(w.most.sending, ++sending);
    await sleep(3);
    w.sent.push(what);
    sending--;
  };
  const chain: Chain = {
    now: () => Promise.resolve(1_000n),
    gas: () => Promise.resolve(10n ** 18n),
    currentBatch: () => Promise.resolve(w.current),
    closesAt: () => Promise.resolve(1_200n),
    batch: (b) => Promise.resolve({ settled: w.settled.has(b), buys: b >= 5n ? [b] : [], sells: [] }),
    trader: () => Promise.resolve(VISITOR),
    hasOrdered: (b, isBuy) => Promise.resolve((w.placed.get(b) ?? []).includes(String(isBuy))),
    settle: async (b) => {
      await send(`settle ${b}`);
      w.settled.add(b);
    },
    place: async (isBuy) => {
      await send(`${isBuy ? 'buy' : 'sell'} ${w.current}`);
      w.placed.set(w.current, [...(w.placed.get(w.current) ?? []), String(isBuy)]);
      return { batch: w.current, id: 1n };
    },
    balanceHandle: () => Promise.resolve(w.handle),
    deposit: async (asset, amount) => {
      for (const step of ['mint', 'approve', 'wrap', 'setOperator', `deposit ${asset} ${amount}`]) await send(step);
    },
  };
  const relayer: Relayer = {
    encryptOrder: (isBuy) => Promise.resolve({ isBuy }),
    decryptBalance: () => Promise.resolve(10n ** 12n),
    encryptDeposit: (amount) => Promise.resolve({ amount }),
  };
  const live: Omit<BotReport, 'now' | 'usage'> = {
    service: BOT_SERVICE,
    state: 'online',
    instance: 'test',
    commit: null,
    address: BOT_ADDRESS,
    startedAt: '2026-12-24T12:00:00.000Z',
    lastPollAt: null,
    lastSettled: null,
    lastOrder: null,
    hasGas: true,
    balanceReadAt: null,
  };
  const trader = createTrader({
    me: BOT_ADDRESS,
    chain,
    live,
    times,
    log: (m) => {
      w.logged.push(m);
    },
    stopping: () => w.stopping,
    relayer: {
      ...relayer,
      encryptOrder: (...a) => relayer.encryptOrder(...a),
      encryptDeposit: (...a) => relayer.encryptDeposit(...a),
      decryptBalance: async (...a) => {
        w.decrypts++;
        w.most.decrypting = Math.max(w.most.decrypting, ++w.decrypting);
        try {
          return await relayer.decryptBalance(...a);
        } finally {
          w.decrypting--;
        }
      },
    },
  });
  /** The bot's loop, as in run.ts, with a short poll. */
  const poll = async (n: number) => {
    for (let i = 0; i < n; i++) {
      await trader.round();
      trader.background();
      await sleep(10);
    }
  };
  return { w, chain, relayer, live, trader, poll };
}
const deposits = (sent: string[]) => sent.filter((s) => s.startsWith('deposit'));

void describe('demo bot, when Zama is slow', () => {
  for (const [name, decryptBalance] of [
    ['a relayer that never answers', NEVER],
    ["a relayer that answers with 24 December's error", NOT_READY],
  ] as const)
    void it(`${name}: the bot settles and places orders, and deposits nothing`, async () => {
      const { w, relayer, live, trader, poll } = world();
      relayer.decryptBalance = decryptBalance;
      for (let batch = 5n; batch < 9n; batch++) {
        w.current = batch;
        const t = Date.now();
        await trader.round(); // the visitor's order may come before the bot's is encrypted
        assert.ok(Date.now() - t < times.checkLimitMs, 'the round waited for the relayer');
        await poll(5);
      }
      const want = ['sell 5', 'settle 5', 'sell 6', 'settle 6', 'sell 7', 'settle 7', 'sell 8'];
      assert.deepEqual(w.sent, want);
      assert.equal(live.lastSettled?.batch, '7');
      assert.equal(live.lastOrder?.batch, '8');
      assert.equal(live.balanceReadAt, null);
      await trader.checkBalance();
      assert.ok(w.logged.some((l) => l.startsWith('balance not read, so no top-up')));
      trader.cancel();
    });

  void it('a relayer that recovers: trading never stopped, and the next check tops up', async () => {
    const { w, relayer, live, trader, poll } = world();
    relayer.decryptBalance = NOT_READY;
    await poll(5);
    w.current = 6n;
    await poll(3);
    assert.deepEqual(w.sent, ['sell 5', 'settle 5', 'sell 6']);
    relayer.decryptBalance = () => Promise.resolve(LOW.base - 1n); // low in both tokens
    await sleep(times.checkEveryMs);
    w.current = 7n;
    await poll(6);
    assert.ok(live.balanceReadAt);
    assert.deepEqual(deposits(w.sent), [`deposit base ${TOP_UP.base}`, `deposit quote ${TOP_UP.quote}`]);
    assert.ok(w.sent.includes('settle 6') && w.sent.includes('sell 7'));
    assert.equal(w.most.sending, 1);
    trader.cancel();
  });

  void it('if one of the two balances cannot be read, neither is topped up', async () => {
    const { w, relayer, trader, poll } = world();
    let n = 0;
    relayer.decryptBalance = () => (++n === 1 ? Promise.resolve(0n) : NOT_READY());
    await poll(5);
    assert.deepEqual(deposits(w.sent), []);
    trader.cancel();
  });

  void it('one check at a time, given up at its time limit; the next one waits its turn', async () => {
    const { w, relayer, trader, poll } = world();
    const signals: AbortSignal[] = [];
    relayer.decryptBalance = (_, signal) => {
      signals.push(signal);
      return NEVER();
    };
    await poll(4);
    assert.equal(w.decrypts, 1); // still waiting: no second one
    await sleep(times.checkLimitMs);
    assert.ok(signals[0].aborted);
    assert.ok(w.logged.some((l) => l.includes('no answer from Zama')));
    await poll(4);
    assert.equal(w.decrypts, 1); // given up, and too early for the next
    await sleep(times.checkEveryMs);
    await poll(1);
    assert.equal(w.decrypts, 2);
    trader.cancel();
  });

  void it('an answer that comes after the time limit is not used', async () => {
    const { w, relayer, live, trader, poll } = world();
    relayer.decryptBalance = async () => {
      await sleep(times.checkLimitMs + 40);
      return 0n;
    };
    await poll(2);
    await sleep(times.checkLimitMs + 120);
    await poll(3);
    assert.deepEqual(deposits(w.sent), []);
    assert.equal(live.balanceReadAt, null);
    trader.cancel();
  });

  void it('the balance check sends nothing itself: a deposit waits for the loop, one token per round', async () => {
    const { w, relayer, trader } = world();
    relayer.decryptBalance = () => Promise.resolve(0n);
    await trader.encryptOrders();
    await trader.checkBalance();
    assert.deepEqual(w.sent, []);
    assert.equal(trader.depositsLeft(), 2);
    await trader.round();
    assert.equal(w.sent[0], 'sell 5'); // trading goes first
    assert.equal(deposits(w.sent).length, 1);
    await trader.round();
    assert.equal(deposits(w.sent).length, 2);
    assert.equal(w.most.sending, 1);
  });

  void it('when the bot stops, a waiting check is cancelled at once and a planned deposit is not started', async () => {
    const waiting = world();
    let signal: AbortSignal | undefined;
    waiting.relayer.decryptBalance = (_, s) => {
      signal = s;
      return NEVER();
    };
    const check = waiting.trader.checkBalance();
    await sleep(5);
    const t = Date.now();
    waiting.w.stopping = true;
    waiting.trader.cancel();
    await check;
    assert.ok(Date.now() - t < 40);
    assert.equal(signal?.aborted, true);

    const planned = world();
    planned.relayer.decryptBalance = () => Promise.resolve(0n);
    await planned.trader.checkBalance();
    planned.w.stopping = true;
    await planned.trader.depositOne();
    assert.deepEqual(planned.w.sent, []);
  });

  void it('if orders cannot be encrypted either, it still settles, and sends the order it has ready', async () => {
    const { w, relayer, trader, poll } = world();
    await trader.encryptOrders();
    relayer.encryptOrder = NEVER;
    relayer.decryptBalance = NEVER;
    await poll(3);
    w.current = 6n;
    await poll(3);
    assert.deepEqual(w.sent, ['sell 5', 'settle 5']);
    relayer.encryptOrder = (isBuy) => Promise.resolve({ isBuy });
    await sleep(times.encryptLimitMs + times.encryptRetryMs);
    await poll(3);
    assert.deepEqual(w.sent, ['sell 5', 'settle 5', 'sell 6']);
    trader.cancel();
  });

  void it('an old balance reading does not make the bot offline', () => {
    const { live } = world();
    const now = '2026-12-24T18:00:00.000Z';
    const report = (balanceReadAt: string | null): BotReport => ({
      ...live,
      now,
      lastPollAt: '2026-12-24T17:59:50.000Z',
      balanceReadAt,
      usage: { rssMb: 1, peakRssMb: 1, cpuSeconds: 1 },
    });
    assert.equal(isPolling(report(null)), true);
    assert.equal(isPolling(report('2026-12-24T12:00:00.000Z')), true);
  });
});
