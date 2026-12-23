// The demo bot's safety rules: one bot per wallet, the right wallet only, a clean stop, and a read-only /status.
// No network, no key, no transaction.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';

import { alwaysOnBot, railwayProblems, waitForOtherBots, walletProblem } from '../../scripts/bots/guards.ts';
import { lifecycle, Stopping } from '../../scripts/bots/lifecycle.ts';
import { acquireLock } from '../../scripts/bots/lock.ts';
import { serveStatus } from '../../scripts/bots/status.ts';
import { BOT_ADDRESS, BOT_SERVICE, type BotReport, isPolling } from '../../web/lib/bot-status.ts';

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const fast = { sleep, stopping: () => false, expiryMs: 600, heldMs: 400, beatMs: 50, settleMs: 60 };
/** Takes the lock, or fails the test. */
const take = async (dir: string, name: string) => {
  const lock = await acquireLock(dir, name, fast);
  if (!lock) throw new Error('told to stop');
  return lock;
};
const DEPLOYER = '0x9E684d923a3294F977aE454167c64E97daB83aF2';
const live = (over: Partial<BotReport> = {}): BotReport => ({
  service: BOT_SERVICE,
  state: 'online',
  instance: 'aaa',
  commit: null,
  address: BOT_ADDRESS,
  now: '2026-12-23T12:00:00.000Z',
  startedAt: '2026-12-23T11:00:00.000Z',
  lastPollAt: '2026-12-23T11:59:50.000Z',
  lastSettled: null,
  lastOrder: null,
  hasGas: true,
  usage: { rssMb: 1, peakRssMb: 1, cpuSeconds: 1 },
  ...over,
});
const json = (x: unknown) => new Response(JSON.stringify(x));
const runs = (...status: string[]) => json({ workflow_runs: status.map((s) => ({ status: s })) });
const inDir = async (f: (dir: string) => Promise<void>) => {
  const dir = mkdtempSync(join(tmpdir(), 'fathom-bot-'));
  try {
    await f(dir);
  } finally {
    rmSync(dir, { recursive: true });
  }
};

void describe('demo bot', function () {
  void it('a second copy waits until the first releases the lock', () =>
    inDir(async (dir) => {
      const first = await take(dir, 'old');
      assert.ok(first.held());
      let taken = false;
      const waiting = take(dir, 'new').finally(() => {
        taken = true;
      });
      await sleep(1_500); // longer than the expiry: a live holder is never pushed out
      assert.equal(taken, false);
      assert.ok(first.held());
      first.release();
      assert.equal(first.held(), false);
      const second = await waiting;
      assert.ok(second.held());
      second.release();
      assert.equal(existsSync(join(dir, 'bot.lock')), false);
    }));

  void it('a lock left by a killed copy is taken over, but only after it expires', () =>
    inDir(async (dir) => {
      writeFileSync(join(dir, 'bot.lock'), 'killed 7');
      const t = Date.now();
      const lock = await take(dir, 'new');
      assert.ok(Date.now() - t >= fast.expiryMs);
      assert.ok(lock.held());
      lock.release();
    }));

  void it('of two copies that find a dead lock together, one trades', () =>
    inDir(async (dir) => {
      writeFileSync(join(dir, 'bot.lock'), 'killed 7');
      let stop = false;
      const o = { ...fast, stopping: () => stop };
      const got: string[] = [];
      const tries = ['x', 'y'].map((n) =>
        acquireLock(dir, n, o).then((l) => {
          if (l) got.push(n);
          return l;
        }),
      );
      await sleep(1_800);
      assert.equal(got.length, 1);
      stop = true;
      for (const l of await Promise.all(tries)) l?.release();
    }));

  void it('a copy whose lock was taken stops sending, and leaves the new lock alone', () =>
    inDir(async (dir) => {
      const lock = await take(dir, 'old');
      const life = lifecycle();
      const send = life.guard(() => Promise.resolve('sent'), lock.held);
      assert.equal(await send(), 'sent');
      writeFileSync(join(dir, 'bot.lock'), 'new 0');
      await sleep(150);
      await assert.rejects(send(), Stopping);
      lock.release();
      assert.equal(readFileSync(join(dir, 'bot.lock'), 'utf8'), 'new 0');
    }));

  void it('only the bot wallet is accepted, never the deployer', () => {
    assert.equal(walletProblem(BOT_ADDRESS, DEPLOYER), undefined);
    assert.match(walletProblem(DEPLOYER, DEPLOYER) ?? '', /deployer key/);
    assert.match(walletProblem('0xB5fC593d55dEa616962DC4A8F6510F5fFD39609F', DEPLOYER) ?? '', /not to the bot wallet/);
  });

  void it('the always-on mode refuses unsafe Railway settings', () => {
    const good = {
      RAILWAY_VOLUME_MOUNT_PATH: '/data',
      RAILWAY_DEPLOYMENT_DRAINING_SECONDS: '180',
      RAILWAY_PUBLIC_DOMAIN: 'bot.example',
      BOT_STATUS_URL: 'https://bot.example/status',
      PORT: '8080',
    };
    assert.deepEqual(railwayProblems(good), []);
    for (const bad of [
      { RAILWAY_VOLUME_MOUNT_PATH: undefined },
      { RAILWAY_DEPLOYMENT_DRAINING_SECONDS: undefined },
      { RAILWAY_DEPLOYMENT_OVERLAP_SECONDS: '20' },
      { RAILWAY_PUBLIC_DOMAIN: 'other.example' },
      { BOT_STATUS_URL: '' },
      { DEPLOYER_PRIVATE_KEY: 'x' },
    ])
      assert.equal(railwayProblems({ ...good, ...bad }).length, 1, JSON.stringify(bad));
  });

  void it('a bot that does not answer clearly is not taken for a stopped one', async () => {
    const ask = async (answer: () => Promise<Response>) => (await alwaysOnBot('https://x/status', answer)).state;
    const railway404 = new Response('', { status: 404, headers: { 'x-railway-fallback': 'true' } });
    assert.equal(await ask(() => Promise.resolve(json(live()))), 'up');
    assert.equal(await ask(() => Promise.resolve(railway404)), 'stopped');
    assert.equal(await ask(() => Promise.resolve(new Response('', { status: 404 }))), 'unknown');
    assert.equal(await ask(() => Promise.resolve(new Response('', { status: 502 }))), 'unknown');
    assert.equal(await ask(() => Promise.resolve(json({ hello: 1 }))), 'unknown');
    assert.equal(await ask(() => Promise.reject(new Error('timeout'))), 'unknown');
  });

  void it('the always-on bot waits to be public, then for a GitHub run to end', async () => {
    const answers = [
      json(live({ instance: 'old' })), // the previous deployment still answers
      json(live({ instance: 'new' })),
      runs('in_progress', 'completed'),
      new Response('', { status: 403 }), // GitHub's hourly limit
      runs('completed'),
    ];
    const asked: string[] = [];
    await waitForOtherBots({
      url: 'https://bot.example/status',
      instance: 'new',
      sleep: () => Promise.resolve(),
      stopping: () => false,
      log: () => undefined,
      fetchFn: (u) => {
        asked.push(new URL(u).host);
        const next = answers.shift();
        return next ? Promise.resolve(next) : Promise.reject(new Error('asked too often'));
      },
    });
    assert.equal(answers.length, 0);
    assert.deepEqual(asked, ['bot.example', 'bot.example', ...Array<string>(3).fill('api.github.com')]);
  });

  void it('if GitHub never answers, it waits as long as a run can last, and says until when', async () => {
    let clock = Date.parse('2026-12-23T12:00:00Z');
    const began = clock;
    const logged: string[] = [];
    await waitForOtherBots({
      url: 'https://bot.example/status',
      instance: 'new',
      sleep: (ms) => {
        clock += ms;
        return Promise.resolve();
      },
      stopping: () => false,
      log: (m) => {
        logged.push(m);
      },
      now: () => clock,
      fetchFn: (u) =>
        (u as string).includes('github')
          ? Promise.reject(new Error('down'))
          : Promise.resolve(json(live({ instance: 'new' }))),
    });
    const waited = (clock - began) / 60_000;
    assert.ok(waited >= 75 && waited <= 78, `waited ${waited} min`);
    assert.equal(logged.length, 2);
    assert.match(logged[0], /NOT TRADING YET.*by about 13:15 UTC.*not a fault/);
    assert.match(logged[1], /going on/);
  });

  void it('/status is read-only, readable from the browser, and has only the public fields', async () => {
    const extra = { ...live(), privateKey: 'must-not-leak' };
    const server = await serveStatus(extra, 0);
    const base = `http://localhost:${(server.address() as AddressInfo).port}`;
    try {
      const res = await fetch(`${base}/status`);
      assert.equal(res.status, 200);
      assert.equal(res.headers.get('access-control-allow-origin'), '*');
      const text = await res.text();
      assert.equal(text.includes('must-not-leak'), false);
      assert.deepEqual(Object.keys(JSON.parse(text) as object).sort(), Object.keys(live()).sort());
      for (const method of ['POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS'])
        assert.equal((await fetch(`${base}/status`, { method })).status, 405, method);
      assert.equal((await fetch(`${base}/`)).status, 410);
    } finally {
      server.closeAllConnections();
      server.close();
    }
  });

  void it('a bot that stopped polling is not online', () => {
    assert.equal(isPolling(live()), true);
    assert.equal(isPolling(live({ lastPollAt: '2026-12-23T11:50:00.000Z' })), false);
    assert.equal(isPolling(live({ lastPollAt: null })), false);
    assert.equal(isPolling(live({ state: 'waiting' })), false);
  });

  void it(
    'on SIGTERM the current transaction finishes and no other starts',
    { skip: process.platform === 'win32' && 'Windows has no SIGTERM; CI runs this on Linux' },
    async () => {
      const child = spawn(process.execPath, ['test/bots/stop-child.ts']);
      let out = '';
      child.stdout.on('data', (d: Buffer) => {
        if (!out && d.toString().includes('sent 1')) child.kill('SIGTERM');
        out += d.toString();
      });
      const code = await new Promise((r) => child.on('exit', r));
      assert.equal(code, 0);
      assert.deepEqual(out.trim().split('\n'), ['sent 1', 'confirmed 1', 'refused', 'left the loop']);
    },
  );
});
