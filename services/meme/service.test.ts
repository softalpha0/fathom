// The meme service's rules, without a network, a key or a transaction: node --test services/meme/service.test.ts
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { describe, it } from 'node:test';

import type { Hex } from 'viem';

import { BOT_ADDRESS } from '../../web/lib/bot-status.ts';
import { CREATOR, DEPLOYER, LOW, RESERVE, SERVICE_ADDRESS, TOP_UP, UPDATE_EVERY } from './config.ts';
import { railwayProblems, walletProblem } from './guards.ts';
import { type Batch, type Chain, createService, type OrderInfo, type Relayer, serial } from './service.ts';
import { newLive, serveStatus } from './status.ts';

const ME = '0x00000000000000000000000000000000000000aa';
const VISITOR = '0x00000000000000000000000000000000000000bb';
const HANDLE: Hex = `0x${'1'.repeat(64)}`;
const NEVER = () => new Promise<never>(() => undefined);

/** A market in batch 5, seconds before anything happens: fresh price, funded wallet, readable full balances. */
function world() {
  const w = {
    now: 1_000_000n,
    observed: 1_000_000n,
    gas: RESERVE * 10n,
    left: 200n,
    batches: new Map<bigint, Batch>(),
    orders: new Map<bigint, OrderInfo>(),
    ordered: new Set<string>(),
    handle: HANDLE,
    wallet: 10_000n,
    sent: [] as string[],
    logged: [] as string[],
    clock: 1_800_000_000_000,
    stopping: false,
  };
  const chain: Chain = {
    now: () => Promise.resolve(w.now),
    gas: () => Promise.resolve(w.gas),
    lastObservationAt: () => Promise.resolve(w.observed),
    currentBatch: () => Promise.resolve(5n),
    closesAt: () => Promise.resolve(w.now + w.left),
    batch: (b) => Promise.resolve(w.batches.get(b) ?? { settled: false, buys: [], sells: [] }),
    order: (id) => Promise.resolve(w.orders.get(id) ?? { trader: VISITOR, cancelled: false }),
    hasOrdered: (b, isBuy) => Promise.resolve(w.ordered.has(`${b} ${isBuy}`)),
    update: () => {
      w.sent.push('update');
      w.observed = w.now;
      return Promise.resolve();
    },
    settle: (b) => {
      w.sent.push(`settle ${b}`);
      w.batches.set(b, { settled: true, buys: [], sells: [] });
      return Promise.resolve();
    },
    place: (isBuy) => {
      w.sent.push(isBuy ? 'buy' : 'sell');
      w.ordered.add(`5 ${isBuy}`);
      return Promise.resolve(5n);
    },
    balanceHandle: () => Promise.resolve(w.handle),
    depositable: (asset) => Promise.resolve(asset === 'quote' ? 2n ** 63n : w.wallet),
    deposit: (asset, amount) => {
      w.sent.push(`deposit ${asset} ${amount}`);
      return Promise.resolve();
    },
  };
  const relayer: Relayer = {
    encryptAnswer: (isBuy) => Promise.resolve({ isBuy }),
    decryptBalance: () => Promise.resolve(10n ** 12n),
    encryptDeposit: (amount) => Promise.resolve({ amount }),
  };
  const live = newLive(ME, 'test');
  const service = createService({
    me: ME,
    chain,
    relayer,
    live,
    log: (m) => {
      w.logged.push(m);
    },
    stopping: () => w.stopping,
    clock: () => w.clock,
    relayerLimitMs: 30,
  });
  return { w, chain, relayer, live, service };
}

void describe('meme service', () => {
  void it('calls update() when 12 minutes have passed, and not before', async () => {
    const { w, service, live } = world();
    w.now = w.observed + UPDATE_EVERY - 1n;
    await service.pass();
    assert.deepEqual(w.sent, []);
    w.now += 1n;
    await service.pass();
    await service.pass();
    assert.deepEqual(w.sent, ['update']);
    assert.ok(live.lastUpdate);
  });

  void it('answers a buy with a sell and a sell with a buy, once per batch', async () => {
    const { w, service } = world();
    w.batches.set(5n, { settled: false, buys: [1n], sells: [] });
    await service.background();
    await service.pass();
    await service.pass();
    assert.deepEqual(w.sent, ['sell']);
    w.batches.set(5n, { settled: false, buys: [1n], sells: [2n] });
    await service.pass();
    assert.deepEqual(w.sent, ['sell', 'buy']);
  });

  void it('does not answer itself, a cancelled order, or an order too late in the batch', async () => {
    const { w, service } = world();
    await service.background();
    w.batches.set(5n, { settled: false, buys: [1n], sells: [2n] });
    w.orders.set(1n, { trader: ME.toUpperCase().replace('0X', '0x'), cancelled: false });
    w.orders.set(2n, { trader: VISITOR, cancelled: true });
    await service.pass();
    assert.deepEqual(w.sent, []);
    w.orders.clear();
    w.left = 5n;
    await service.pass();
    assert.deepEqual(w.sent, []);
  });

  void it('settles closed batches that have orders; one that is refused does not hold up the others', async () => {
    const { w, chain, service, live } = world();
    w.batches.set(4n, { settled: false, buys: [1n], sells: [] });
    w.batches.set(3n, { settled: false, buys: [], sells: [2n] });
    w.batches.set(2n, { settled: true, buys: [3n], sells: [] });
    const settle = chain.settle;
    chain.settle = (b) => (b === 4n ? Promise.reject(new Error('PriceOutsideLadder')) : settle(b));
    assert.equal(await service.pass(), true);
    await service.pass();
    assert.deepEqual(w.sent, ['settle 3']);
    assert.equal(live.lastSettled?.batch, '3');
    assert.equal(w.logged.filter((l) => l.includes('PriceOutsideLadder')).length, 1); // said once, not every round
  });

  // 24 Dec 2026: Zama's testnet stopped decrypting new values for hours.
  void it('while the relayer never answers, it still updates, settles and sends the answers it has', async () => {
    const { w, relayer, service, live } = world();
    await service.background(); // both answers are encrypted, then the relayer hangs
    relayer.encryptAnswer = NEVER;
    relayer.decryptBalance = NEVER;
    w.clock += 60 * 60_000;
    void service.background();
    w.now += UPDATE_EVERY;
    w.batches.set(4n, { settled: false, buys: [1n], sells: [2n] });
    w.batches.set(5n, { settled: false, buys: [3n], sells: [] });
    assert.equal(await service.pass(), true);
    assert.deepEqual(w.sent, ['update', 'settle 4', 'sell']);
    assert.ok(live.lastPollAt);
  });

  void it('gives up on a request that is never answered, and is back to normal once the relayer is', async () => {
    const { w, relayer, service, live } = world();
    const good = { ...relayer };
    const signals: AbortSignal[] = [];
    const silent = (_: unknown, signal: AbortSignal) => {
      signals.push(signal);
      return NEVER();
    };
    Object.assign(relayer, { encryptAnswer: silent, decryptBalance: silent });
    w.batches.set(5n, { settled: false, buys: [3n], sells: [] });
    await service.pass();
    await service.background(); // ends by itself
    assert.equal(signals.length, 3); // one answer, two balances
    assert.ok(signals.every((x) => x.aborted));
    assert.equal(live.decryption, 'failing');
    assert.deepEqual(w.sent, []);
    Object.assign(relayer, good, { decryptBalance: () => Promise.resolve(0n) });
    w.clock += 15 * 60_000;
    await service.background();
    await service.pass();
    assert.equal(live.decryption, 'ok');
    assert.deepEqual(w.sent, [`deposit base ${TOP_UP.base}`, `deposit quote ${TOP_UP.quote}`, 'sell']);
  });

  void it('deposits nothing if the amount cannot be encrypted', async () => {
    const { w, relayer, service } = world();
    relayer.decryptBalance = () => Promise.resolve(0n);
    relayer.encryptDeposit = NEVER;
    await service.pass();
    await service.background();
    assert.deepEqual(w.sent, []);
  });

  void it('a balance it cannot read stops deposits only, and /status says so', async () => {
    const { w, relayer, service, live } = world();
    relayer.decryptBalance = () => Promise.reject(new Error('[readiness_check_timed_out]: not ready'));
    await service.pass();
    await service.background();
    assert.equal(live.decryption, 'failing');
    assert.deepEqual(w.sent, []);
    w.batches.set(5n, { settled: false, buys: [], sells: [1n] });
    await service.pass();
    assert.deepEqual(w.sent, ['buy']);
  });

  void it('/status says decryption is failing if either balance cannot be read, whichever it is', async () => {
    for (const bad of ['base', 'quote'] as const) {
      const { w, chain, relayer, service, live } = world();
      const handles = { base: HANDLE, quote: `0x${'2'.repeat(64)}` } as const;
      chain.balanceHandle = (asset) => Promise.resolve(handles[asset]);
      const read = relayer.decryptBalance;
      relayer.decryptBalance = (h, signal) =>
        h === handles[bad] ? Promise.reject(new Error('not ready')) : read(h, signal);
      await service.pass();
      await service.background();
      assert.equal(live.decryption, 'failing', `${bad} unreadable`);
      relayer.decryptBalance = read;
      w.clock += 15 * 60_000;
      await service.background();
      assert.equal(live.decryption, 'ok');
    }
  });

  void it('tops up a low balance, with no more tokens than the wallet has', async () => {
    const { w, relayer, service } = world();
    await service.pass();
    relayer.decryptBalance = () => Promise.resolve(LOW.base - 1n);
    w.wallet = 700n;
    await service.background();
    assert.deepEqual(w.sent, ['deposit base 700', `deposit quote ${TOP_UP.quote}`]);
    const empty = world();
    empty.w.handle = `0x${'0'.repeat(64)}`; // never deposited: nothing to decrypt
    empty.relayer.decryptBalance = NEVER;
    empty.w.wallet = 0n;
    await empty.service.pass();
    await empty.service.background();
    assert.deepEqual(empty.w.sent, [`deposit quote ${TOP_UP.quote}`]);
  });

  void it('with little tBNB left it only calls update()', async () => {
    const { w, service, live } = world();
    await service.background();
    w.gas = RESERVE - 1n;
    w.now += UPDATE_EVERY;
    w.batches.set(4n, { settled: false, buys: [1n], sells: [2n] });
    w.batches.set(5n, { settled: false, buys: [3n], sells: [] });
    await service.pass();
    assert.deepEqual(w.sent, ['update']);
    assert.equal(live.hasGas, false);
  });

  void it('a failed update() does not stop the rest, and the round does not count as a good one', async () => {
    const { w, chain, service, live } = world();
    chain.update = () => Promise.reject(new Error('RPC down'));
    w.now += UPDATE_EVERY;
    w.batches.set(4n, { settled: false, buys: [1n], sells: [] });
    assert.equal(await service.pass(), false);
    assert.deepEqual(w.sent, ['settle 4']);
    assert.equal(live.lastPollAt, null);
  });

  void it('once told to stop it starts nothing', async () => {
    const { w, service, live } = world();
    await service.background();
    w.stopping = true;
    w.now += UPDATE_EVERY;
    w.batches.set(5n, { settled: false, buys: [3n], sells: [] });
    await service.pass();
    await service.background();
    assert.deepEqual(w.sent, []);
    assert.equal(live.lastPollAt, null);
  });

  void it('sends one transaction at a time, in order, and goes on after a failed one', async () => {
    const queue = serial();
    const events: string[] = [];
    const send = queue.wrap(async (name: string) => {
      events.push(`${name} starts`);
      await new Promise((r) => setTimeout(r, 20));
      if (name === 'b') throw new Error('reverted');
      events.push(`${name} ends`);
    });
    const all = Promise.allSettled([send('a'), send('b'), send('c')]);
    await queue.idle();
    assert.deepEqual(events, ['a starts', 'a ends', 'b starts', 'c starts', 'c ends']);
    assert.deepEqual(
      (await all).map((r) => r.status),
      ['fulfilled', 'rejected', 'fulfilled'],
    );
  });

  void it("refuses the creator's, the deployer's and the BNB bot's wallet, and any it was not given", () => {
    assert.match(walletProblem(CREATOR, CREATOR) ?? '', /creator/);
    assert.match(walletProblem(DEPLOYER, DEPLOYER) ?? '', /deployer/);
    assert.match(walletProblem(BOT_ADDRESS, BOT_ADDRESS) ?? '', /BNB bot/);
    assert.match(walletProblem(VISITOR, ME) ?? '', /not to the service/);
    assert.match(walletProblem(ME, '') ?? '', /no wallet yet/);
    assert.equal(walletProblem(ME, ME), undefined);
    if (SERVICE_ADDRESS) assert.equal(walletProblem(SERVICE_ADDRESS), undefined);
  });

  void it('refuses unsafe Railway settings', () => {
    const good = { RAILWAY_VOLUME_MOUNT_PATH: '/data', RAILWAY_DEPLOYMENT_DRAINING_SECONDS: '180', PORT: '8080' };
    assert.deepEqual(railwayProblems(good), []);
    for (const bad of [
      { RAILWAY_VOLUME_MOUNT_PATH: undefined },
      { RAILWAY_DEPLOYMENT_DRAINING_SECONDS: undefined },
      { RAILWAY_DEPLOYMENT_OVERLAP_SECONDS: '20' },
      { PORT: undefined },
      { BOT_PRIVATE_KEY: 'x' },
      { DEPLOYER_PRIVATE_KEY: 'x' },
    ])
      assert.equal(railwayProblems({ ...good, ...bad }).length, 1, JSON.stringify(bad));
  });

  void it('/status is read-only and has only the public fields', async () => {
    const extra = { ...newLive(ME, 'test'), privateKey: 'must-not-leak' };
    const server = await serveStatus(extra, 0);
    const base = `http://localhost:${(server.address() as AddressInfo).port}`;
    try {
      const res = await fetch(`${base}/status`);
      assert.equal(res.status, 200);
      const text = await res.text();
      assert.equal(text.includes('must-not-leak'), false);
      assert.deepEqual(
        Object.keys(JSON.parse(text) as object).sort(),
        [...Object.keys(newLive(ME, 'test')), 'now', 'usage'].sort(),
      );
      assert.equal((await fetch(`${base}/status`, { method: 'POST' })).status, 405);
      assert.equal((await fetch(`${base}/`)).status, 404);
    } finally {
      server.closeAllConnections();
      server.close();
    }
  });
});
