// What the /meme page says and allows (web/lib/meme-rules.ts, web/lib/meme-status.ts), without a browser or a chain.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

import { fundingOf, locks, paysWith, zeroSize } from '../../web/lib/funding.ts';
import { clock, LATE_UNDER, LOOKS_EVERY, NEEDS_LEFT, ORDER_SECONDS, orderStage, stepOf } from '../../web/lib/late.ts';
import {
  MEME_DEFAULTS,
  MIN_UNITS,
  pauseOf,
  PER_SIDE,
  priceText,
  TOKENS_PER_UNIT,
  tokensText,
  unitsOf,
} from '../../web/lib/meme-rules.ts';
import { MEME_SERVICE, serviceStateOf } from '../../web/lib/meme-status.ts';

const NOW = 1_800_000_000;
const min = (n: number) => n * 60;
/** A price recorded `age` minutes ago, in a batch with `left` minutes to go. */
const reading = (age: number, error?: string, left = 3) => ({
  error,
  now: NOW,
  lastObservationAt: NOW - min(age),
  closesAt: NOW + min(left),
});

void describe('the numbers on the /meme page', () => {
  void it('shows tokens, never encrypted units', () => {
    assert.equal(tokensText(250n), '50,000,000');
    assert.equal(tokensText(MIN_UNITS), '2,000,000');
    assert.equal(unitsOf('50,000,000'), 250n);
    assert.equal(unitsOf(' 50000000 '), 250n);
    assert.equal(unitsOf('399,999'), 1n); // rounded down to a step of 200,000
    for (const bad of ['', '1.5', '-1', '1e9', 'abc']) assert.throws(() => unitsOf(bad), /whole number of tokens/);
  });

  void it('shows the price per 1 million tokens exactly', () => {
    assert.equal(priceText(4545n), '$0.022725');
    assert.equal(priceText(3600n), '$0.018000');
    assert.equal(priceText(1_000_000n), '$5.000000');
  });

  void it('uses the same constants as the contracts', () => {
    const read = (f: string) => readFileSync(`contracts/meme/${f}.sol`, 'utf8').replaceAll('_', '');
    assert.match(read('FathomMemeMarket'), new RegExp(`MIN.?SIZE = ${MIN_UNITS};`, 'i'));
    assert.match(read('FathomMemeMarket'), new RegExp(`MAX.?ORDERS.?PER.?SIDE = ${PER_SIDE};`, 'i'));
    // pnpm verify compares this one with the deployed wrapper's rate().
    const checks = readFileSync('evidence/fourmeme/checks.ts', 'utf8').replaceAll('_', '');
    assert.ok(checks.includes(`RATE = ${TOKENS_PER_UNIT}n * 10n ** 18n`));
  });

  void it('starts with a deposit that covers the starting order at the highest price', () => {
    const { order, deposit, depositAsset } = MEME_DEFAULTS;
    assert.equal(order.isBuy, true);
    assert.equal(depositAsset, 'quote');
    const top = 5400n; // the ladder's top on 24 Dec 2026
    assert.ok(unitsOf(order.size) >= MIN_UNITS);
    assert.ok(unitsOf(order.size) * top <= BigInt(deposit.quote) * 1_000_000n);
  });
});

void describe('when the /meme page takes no orders', () => {
  void it('is open with a price that lasts until the batch settles', () => {
    assert.equal(pauseOf(reading(5)), undefined);
    assert.equal(pauseOf(reading(50, undefined, 5)), undefined);
  });

  void it('pauses before the price runs out, if the batch could not settle in time', () => {
    const p = pauseOf(reading(57, undefined, 4));
    assert.match(p?.why ?? '', /57 minutes ago.*expires before this batch/);
    assert.match(p?.next ?? '', /30 minutes after/);
  });

  void it('says that the price is too old, how old, and how it restarts', () => {
    const p = pauseOf(reading(180, 'NotEnoughHistory'));
    assert.match(p?.why ?? '', /too old.*3 hours ago/);
    assert.match(p?.next ?? '', /update\(\).*30 minutes after/);
  });

  void it('says how long is left after a restart', () => {
    const p = pauseOf(reading(10, 'NotEnoughHistory'));
    assert.match(p?.why ?? '', /just restarted/);
    assert.match(p?.next ?? '', /20 minutes at the latest/);
  });

  void it('gives a reason for every other error, known or not', () => {
    for (const e of ['StaleBnbPrice', 'EmptyPool', 'PriceIsZero', 'PriceOutsideLadder', 'SomethingNew'])
      assert.ok(pauseOf(reading(5, e))?.why, e);
  });
});

void describe('whether the /meme page says someone takes the other side', () => {
  const at = (seconds: number) => new Date(NOW * 1000 - seconds * 1000).toISOString();
  const report = (over: object = {}) => ({
    service: MEME_SERVICE,
    state: 'online',
    now: at(0),
    lastPollAt: at(20),
    hasGas: true,
    ...over,
  });

  void it('only when the service is running and has gas', () => {
    assert.equal(serviceStateOf(report()), 'online');
    assert.equal(serviceStateOf(report({ hasGas: false })), 'out-of-gas');
    assert.equal(serviceStateOf(report({ lastPollAt: at(600) })), 'offline');
    assert.equal(serviceStateOf(report({ lastPollAt: null })), 'offline');
    assert.equal(serviceStateOf(report({ state: 'stopping' })), 'offline');
    assert.equal(serviceStateOf(report({ state: 'waiting' })), 'starting');
  });

  void it('never on an answer from something else', () => {
    for (const r of [undefined, null, 'ok', {}, { ...report(), service: 'fathom-bot' }])
      assert.equal(serviceStateOf(r), 'unknown');
  });
});

void describe('an order too late for its batch, on /trade and /meme', () => {
  void it('uses what the bot and the service really need', () => {
    const needs = (file: string) =>
      Number(/MIN_LEFT = (\d+)n/.exec(readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8'))?.[1]);
    assert.equal(NEEDS_LEFT.bnb, needs('scripts/bots/trader.ts'));
    assert.equal(NEEDS_LEFT.meme, needs('services/meme/config.ts'));
  });

  void it('leaves time to send the order, for the other side to see it, and to answer', () => {
    for (const market of ['bnb', 'meme'] as const)
      assert.ok(Number(LATE_UNDER[market]) >= ORDER_SECONDS + LOOKS_EVERY + NEEDS_LEFT[market], market);
  });

  void it('shows the countdown as minutes and seconds', () => {
    assert.equal(clock(105n), '1:45');
    assert.equal(clock(60n), '1:00');
    assert.equal(clock(9n), '0:09');
    assert.equal(clock(0n), '0:00');
  });

  void it("keeps the visitor's price, not its place on the ladder, when a new batch opens", () => {
    assert.equal(stepOf([460n, 462n, 464n], 464n), 2);
    assert.equal(stepOf([462n, 464n, 466n], 464n), 1);
    assert.equal(stepOf([466n, 468n], 464n), undefined);
    assert.equal(stepOf([466n], undefined), undefined);
    assert.equal(stepOf(undefined, 464n), undefined);
  });
});

void describe('an order from a wallet with nothing to trade, on /trade and /meme', () => {
  const NONE = `0x${'0'.repeat(64)}`;
  const SOME = `0x${'0'.repeat(62)}61`;

  void it('is stopped only when the balance is certainly empty: never used, or decrypted', () => {
    assert.equal(fundingOf({ least: 1n }), 'checking');
    assert.equal(fundingOf({ handle: NONE, least: 1n }), 'never');
    assert.equal(fundingOf({ handle: SOME, clear: 0n, least: 1n }), 'short');
    assert.equal(fundingOf({ handle: SOME, clear: 471_999n, least: 472_000n }), 'short');
    assert.equal(fundingOf({ handle: SOME, clear: 472_000n, least: 472_000n }), 'enough');
  });

  void it('does not claim to know a balance that was used before and is not decrypted', () => {
    assert.equal(fundingOf({ handle: SOME, least: 1n }), 'unknown');
  });

  void it('is not stopped after a deposit, even if the RPC node is a block behind', () => {
    assert.equal(fundingOf({ handle: NONE, deposited: true, least: 1n }), 'unknown');
  });

  void it('asks for the token that the side pays with, as the contracts lock it', () => {
    assert.equal(paysWith(true), 'quote');
    assert.equal(paysWith(false), 'base');
    assert.equal(locks(true, 1000n, 472n), 472_000n);
    assert.equal(locks(false, 1000n, 472n), 1000n);
    for (const f of ['FathomMarket', 'meme/FathomMemeMarket']) {
      const code = readFileSync(`contracts/${f}.sol`, 'utf8');
      assert.match(code, /vault\.lock\(msg\.sender, quote, /);
      assert.match(code, /vault\.lock\(msg\.sender, base, /);
    }
  });

  void it('says why a decrypted order has size 0', () => {
    assert.equal(zeroSize({ size: 0n, locked: 0n }), 'empty');
    assert.equal(zeroSize({ size: 0n, locked: 300_000n }), 'small');
    assert.equal(zeroSize({ size: 1000n, locked: 472_000n }), undefined);
  });
});

void describe('waiting for a result, under My orders', () => {
  const order = { batchId: 7n, open: 7n, cancelled: false, settled: false, seen: false };

  void it('counts down while the batch is open, then says it has closed, then that the result is ready', () => {
    assert.equal(orderStage(order), 'counting');
    assert.equal(orderStage({ ...order, open: 8n }), 'settling');
    assert.equal(orderStage({ ...order, open: 8n, settled: true }), 'ready');
  });

  void it('says nothing once the owner has seen the result, or if there will be none', () => {
    assert.equal(orderStage({ ...order, open: 8n, settled: true, seen: true }), undefined);
    assert.equal(orderStage({ ...order, cancelled: true }), undefined);
    assert.equal(orderStage({ ...order, open: undefined }), undefined);
  });
});
