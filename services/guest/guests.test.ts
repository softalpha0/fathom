// node --test services/guest/guests.test.ts: the guest service without a chain, on a fake one that counts transfers.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';

import type { Hex } from 'viem';

import { BOT_ADDRESS } from '../../web/lib/bot-status.ts';
import { guestsWelcome, type GuestAnswer, type GuestReport, type Puzzle } from '../../web/lib/guest-status.ts';
import { solvePuzzle } from '../../web/lib/guest-puzzle.ts';
import { CREATOR, DEPLOYER, SERVICE_ADDRESS } from '../meme/config.ts';
import { AMOUNT, DAY_MS, GAS } from './config.ts';
import { createGuests, type Chain } from './guests.ts';
import { serve } from './http.ts';
import { newPuzzle, solved } from './puzzle.ts';
import { settings as read, walletProblem, type Settings } from './settings.ts';
import { openStore } from './store.ts';
import { hashNetwork, networkOf } from './visitor.ts';

const SECRET = 'a test secret, 32 characters long';
const NOON = Date.parse('2026-12-28T12:00:00Z');
const wallet = (n: number): Hex => `0x${n.toString(16).padStart(40, '0')}`;
const temp = () => mkdtempSync(join(tmpdir(), 'guests-'));
const defaults: Settings = { on: true, dailyLimit: 20, reset: '', addressCheck: false };

/** A chain with one wallet. It takes a signed transaction once, like the real one, and counts who got what. */
function fakeChain(balance = AMOUNT * 1000n) {
  const c = {
    balance,
    nonce: 0,
    received: new Map<string, number>(),
    mined: new Map<string, 'success' | 'reverted'>(),
    sends: 0,
    signed: 0,
    /** What sending does: works, is lost, or works but the reply is lost. */
    mode: 'ok' as 'ok' | 'lost' | 'reply-lost',
    used: new Set<string>(),
    reads: true,
  };
  const chain: Chain = {
    balance: () => (c.reads ? Promise.resolve(c.balance) : Promise.reject(new Error('no answer'))),
    gasPrice: () => Promise.resolve(100_000_000n),
    nonce: () => Promise.resolve(c.nonce),
    isNew: (a) => Promise.resolve(!c.received.has(a) && !c.used.has(a)),
    sign(to, nonce) {
      c.signed++;
      const raw: Hex = `0x${Buffer.from(JSON.stringify({ to, nonce, n: c.signed })).toString('hex')}`;
      return Promise.resolve({ raw, hash: `0x${createHash('sha256').update(raw).digest('hex')}` });
    },
    send(raw) {
      c.sends++;
      if (c.mode === 'lost') return Promise.reject(new Error('no answer'));
      const { to, nonce } = JSON.parse(Buffer.from(raw.slice(2), 'hex').toString()) as { to: string; nonce: number };
      const hash = `0x${createHash('sha256').update(raw).digest('hex')}`;
      if (nonce === c.nonce) {
        c.nonce++;
        c.balance -= AMOUNT;
        c.received.set(to, (c.received.get(to) ?? 0) + 1);
        c.mined.set(hash, 'success');
      }
      return c.mode === 'reply-lost' ? Promise.reject(new Error('no answer')) : Promise.resolve();
    },
    receipt: (hash) => Promise.resolve(c.mined.get(hash)),
  };
  return { c, chain };
}

function setup(over: Partial<Settings> = {}, dir = temp(), fake = fakeChain()) {
  const time = { now: NOON };
  const flags = { stopping: false, held: true };
  const lines: string[] = [];
  const start = (s: Partial<Settings> = over) =>
    createGuests({
      chain: fake.chain,
      store: openStore(dir, { ...defaults, ...s }.reset, 'service'),
      settings: { ...defaults, ...s },
      held: () => flags.held,
      stopping: () => flags.stopping,
      sleep: (ms) => {
        time.now += ms;
        return new Promise((r) => setImmediate(r));
      },
      log: (m) => lines.push(m),
      clock: () => time.now,
      confirmMs: 6_000,
    });
  return { ...fake, dir, time, flags, lines, start, guests: start() };
}
const net = (n: number) => hashNetwork(SECRET, `198.51.100.${n}`);
const no = (why: string) => ({ state: 'refused', why });
const yes = { state: 'sent' };

void describe('nobody is paid twice', () => {
  void it('a retry, a double tap and ten requests at once pay one time', async () => {
    const t = setup();
    const all = await Promise.all(Array.from({ length: 10 }, () => t.guests.ask(wallet(1), net(1))));
    assert.ok(all.every((a) => a.state === 'sent'));
    assert.deepEqual(await t.guests.ask(wallet(1), net(2)), yes);
    assert.deepEqual(await t.guests.ask(wallet(1).toUpperCase().replace('0X', '0x') as Hex, net(1)), yes);
    assert.equal(t.c.received.get(wallet(1)), 1);
    assert.equal(t.c.signed, 1);
    assert.equal(t.guests.counts().guestsToday, 1);
  });

  void it('is on disk before it is sent', async () => {
    const t = setup();
    const { send } = t.chain;
    let checked = false;
    t.chain.send = (raw) => {
      const saved = JSON.parse(readFileSync(join(t.dir, 'guests.json'), 'utf8')) as {
        paid: Record<string, { state: string; raw: string }>;
        day: { count: number };
      };
      assert.equal(saved.paid[wallet(1)].state, 'sending');
      assert.equal(saved.paid[wallet(1)].raw, raw);
      assert.equal(saved.day.count, 1);
      checked = true;
      return send(raw);
    };
    await t.guests.ask(wallet(1), net(1));
    assert.ok(checked);
  });

  void it('sends nothing if the record cannot be written', async () => {
    const fake = fakeChain();
    const store = openStore(temp(), '', 'service');
    store.change = () => {
      throw new Error('disk full');
    };
    const guests = createGuests({
      chain: fake.chain,
      store,
      settings: defaults,
      held: () => true,
      stopping: () => false,
      sleep: () => Promise.resolve(),
      log: () => undefined,
    });
    assert.deepEqual(await guests.ask(wallet(1), net(1)), no('unavailable'));
    assert.equal(fake.c.sends, 0);
  });

  void it('a restart between the record and the sending sends the same transaction', async () => {
    const t = setup();
    t.c.mode = 'lost';
    assert.deepEqual(await t.guests.ask(wallet(1), net(1)), { state: 'sending' });
    assert.equal(t.c.received.size, 0);
    const again = t.start();
    t.c.mode = 'ok';
    assert.deepEqual(again.known(wallet(1)), { state: 'sending' });
    await again.tick();
    assert.deepEqual(again.known(wallet(1)), yes);
    assert.deepEqual(await again.ask(wallet(1), net(1)), yes);
    assert.equal(t.c.received.get(wallet(1)), 1);
    assert.equal(t.c.signed, 1, 'nothing new was signed');
    assert.equal(again.counts().guestsToday, 1);
  });

  void it('a lost reply from the chain, and a restart after it, pay one time', async () => {
    const t = setup();
    t.c.mode = 'reply-lost';
    assert.deepEqual(await t.guests.ask(wallet(1), net(1)), yes);
    const again = t.start();
    assert.deepEqual(await again.ask(wallet(1), net(1)), yes);
    assert.equal(t.c.received.get(wallet(1)), 1);
  });

  void it('one payment at a time: the next guest waits until the last one is in a block', async () => {
    const t = setup();
    t.c.mode = 'lost';
    assert.deepEqual(await t.guests.ask(wallet(1), net(1)), { state: 'sending' });
    assert.deepEqual(await t.guests.ask(wallet(2), net(2)), no('busy'));
    assert.equal(t.c.signed, 1);
    t.c.mode = 'ok';
    assert.deepEqual(await t.guests.ask(wallet(2), net(2)), yes);
    assert.deepEqual([...t.c.received], [[wallet(1), 1], [wallet(2), 1]]); // prettier-ignore
  });

  void it('uses the next number even when the RPC lags behind', async () => {
    const t = setup();
    await t.guests.ask(wallet(1), net(1));
    t.chain.nonce = () => Promise.resolve(0);
    assert.deepEqual(await t.guests.ask(wallet(2), net(2)), yes);
    assert.equal(t.c.received.get(wallet(2)), 1);
  });

  void it('a payment that can never be in a block is given up, and not repeated', async () => {
    const t = setup();
    t.c.mode = 'lost';
    await t.guests.ask(wallet(1), net(1));
    t.c.nonce = 1; // something else used its number
    await t.guests.tick();
    assert.deepEqual(t.guests.known(wallet(1)), { state: 'sending' }, 'not yet: the RPC may only be late');
    t.time.now += 31 * 60_000;
    await t.guests.tick();
    assert.deepEqual(await t.guests.ask(wallet(1), net(1)), no('used'));
    assert.equal(t.c.signed, 1);
  });

  void it('a damaged record stops the start instead of being replaced', () => {
    for (const bad of ['', '{', '{"version":2}', 'null']) {
      const dir = temp();
      writeFileSync(join(dir, 'guests.json'), bad);
      assert.throws(() => openStore(dir, '', 'service'));
      assert.equal(readFileSync(join(dir, 'guests.json'), 'utf8'), bad);
    }
  });

  void it('sends nothing while stopping, or without the lock', async () => {
    const t = setup();
    t.flags.held = false;
    assert.deepEqual(await t.guests.ask(wallet(1), net(1)), no('unavailable'));
    t.flags.held = true;
    t.flags.stopping = true;
    assert.deepEqual(await t.guests.ask(wallet(1), net(1)), no('unavailable'));
    assert.equal(t.c.signed, 0);
  });
});

void describe('the limits', () => {
  void it('three guests a day per internet address, then the next day again', async () => {
    const t = setup();
    for (const n of [1, 2, 3]) assert.deepEqual(await t.guests.ask(wallet(n), net(1)), yes);
    assert.deepEqual(await t.guests.ask(wallet(4), net(1)), no('too-many'));
    assert.deepEqual(await t.guests.ask(wallet(4), net(2)), yes, 'another internet address still works');
    assert.deepEqual(await t.start().ask(wallet(5), net(1)), no('too-many'), 'a restart does not reset it');
    t.time.now += DAY_MS;
    assert.deepEqual(await t.guests.ask(wallet(5), net(1)), yes);
  });

  void it('the daily total, across restarts, until midnight UTC', async () => {
    const t = setup({ dailyLimit: 2 });
    await t.guests.ask(wallet(1), net(1));
    await t.guests.ask(wallet(2), net(2));
    assert.deepEqual(await t.guests.ask(wallet(3), net(3)), no('day-full'));
    assert.deepEqual(await t.start().ask(wallet(3), net(3)), no('day-full'));
    assert.deepEqual(t.guests.counts(), { on: true, guestsToday: 2, guestsLeftToday: 0, guestsBalanceCanPay: 995 });
    t.time.now = Date.parse('2026-12-29T00:00:01Z');
    assert.equal(t.guests.counts().guestsToday, 0);
    assert.deepEqual(await t.guests.ask(wallet(3), net(3)), yes);
  });

  void it('requests at the same time cannot pass the daily total together', async () => {
    const t = setup({ dailyLimit: 2 });
    const all = await Promise.all([1, 2, 3, 4, 5].map((n) => t.guests.ask(wallet(n), net(n))));
    assert.equal(all.filter((a) => a.state === 'sent').length, 2);
    assert.equal(t.c.received.size, 2);
  });

  void it('a new GUEST_RESET starts the count again, once, and pays nobody twice', async () => {
    const t = setup({ dailyLimit: 2 });
    await t.guests.ask(wallet(1), net(1));
    await t.guests.ask(wallet(2), net(1));
    const reset = t.start({ dailyLimit: 2, reset: '1' });
    assert.equal(reset.counts().guestsLeftToday, 2);
    assert.deepEqual(await reset.ask(wallet(1), net(9)), yes);
    assert.equal(reset.counts().guestsToday, 0, 'a wallet that was paid before does not count again');
    assert.deepEqual(await reset.ask(wallet(3), net(1)), yes);
    assert.deepEqual(await reset.ask(wallet(4), net(1)), no('too-many'), 'the limit per internet address stays');
    assert.equal(t.start({ dailyLimit: 2, reset: '1' }).counts().guestsToday, 1, 'the same value resets nothing');
    assert.equal(t.c.received.get(wallet(1)), 1);
  });

  void it('an empty wallet, an address that is not new, and the off switch', async () => {
    const poor = setup({}, temp(), fakeChain(AMOUNT + GAS * 100_000_000n - 1n));
    assert.deepEqual(await poor.guests.ask(wallet(1), net(1)), no('empty'));
    assert.equal(poor.guests.counts().guestsBalanceCanPay, 0);
    const t = setup();
    t.c.used.add(wallet(1));
    assert.deepEqual(await t.guests.ask(wallet(1), net(1)), no('used'));
    const off = setup({ on: false });
    assert.deepEqual(await off.guests.ask(wallet(1), net(1)), no('off'));
    for (const x of [poor, t, off]) assert.equal(x.guests.counts().guestsToday, 0, 'a refusal is not counted');
  });

  void it('pays nobody when the chain cannot be read, or gas is too expensive', async () => {
    const t = setup();
    t.c.reads = false;
    assert.deepEqual(await t.guests.ask(wallet(1), net(1)), no('unavailable'));
    t.c.reads = true;
    t.chain.gasPrice = () => Promise.resolve(2_000_000_000n);
    assert.deepEqual(await t.guests.ask(wallet(1), net(1)), no('unavailable'));
    assert.equal(t.c.signed, 0);
  });
});

void describe('internet addresses', () => {
  void it('IPv4 as it is, IPv6 by its /64 network', () => {
    assert.equal(networkOf('203.0.113.7'), '203.0.113.7');
    assert.equal(networkOf('::ffff:203.0.113.7'), '203.0.113.7');
    assert.equal(networkOf('::ffff:cb00:7107'), '203.0.113.7');
    assert.equal(networkOf('2001:db8:1:2:aaaa::1'), '2001:db8:1:2::/64');
    assert.equal(networkOf('2001:0DB8:0001:0002:ffff:ffff:ffff:ffff'), '2001:db8:1:2::/64');
    assert.notEqual(networkOf('2001:db8:1:3::1'), networkOf('2001:db8:1:2::1'));
    assert.equal(networkOf('2001:db8::1'), '2001:db8:0:0::/64');
  });
  void it('refuses what is not one public address', () => {
    for (const bad of [
      undefined,
      '',
      'x',
      '1.2.3',
      '203.0.113.7, 10.0.0.1',
      '10.0.0.1',
      '100.64.0.3',
      '127.0.0.1',
      '::1',
      'fd12::1',
      'fe80::1%eth0',
      '::ffff:10.0.0.1',
    ])
      // prettier-ignore
      assert.equal(networkOf(bad), undefined, String(bad));
    assert.equal(networkOf(['203.0.113.7', '203.0.113.8']), undefined);
  });
  void it('keeps a keyed hash only, and deletes it after a day', async () => {
    assert.match(net(1), /^[0-9a-f]{64}$/);
    assert.notEqual(hashNetwork('another secret', '198.51.100.1'), net(1));
    const t = setup();
    await t.guests.ask(wallet(1), net(1));
    const file = () => readFileSync(join(t.dir, 'guests.json'), 'utf8');
    assert.ok(file().includes(net(1)) && !file().includes('198.51.100'));
    t.time.now += DAY_MS - 60_000;
    await t.guests.tick();
    assert.ok(file().includes(net(1)));
    t.time.now += 60_000;
    await t.guests.tick();
    assert.ok(!file().includes(net(1)));
    assert.ok(file().includes(wallet(1)), 'the paid wallet stays, so it is never paid again');
  });
});

void describe('the puzzle', () => {
  void it('the page can solve it, for this wallet only, for five minutes', async () => {
    const p = newPuzzle(SECRET, wallet(1), NOON, 8);
    const answer = await solvePuzzle(p);
    assert.ok(solved(SECRET, wallet(1), p.challenge, answer, NOON, 8));
    assert.ok(!solved(SECRET, wallet(2), p.challenge, answer, NOON, 8));
    assert.ok(!solved('another secret', wallet(1), p.challenge, answer, NOON, 8));
    assert.ok(!solved(SECRET, wallet(1), p.challenge, answer, NOON + 6 * 60_000, 8));
    assert.ok(!solved(SECRET, wallet(1), p.challenge.replace(String(NOON).slice(0, 5), '99999'), answer, NOON, 8));
    for (const bad of [undefined, 1, '', 'x', '1'.repeat(30)])
      assert.ok(!solved(SECRET, wallet(1), p.challenge, bad, NOON, 8));
  });
});

void describe('over HTTP', () => {
  const open: { close: () => void }[] = [];
  after(() => {
    for (const s of open) s.close();
  });
  async function online(over: Partial<Settings> = {}, bits = 8) {
    const t = setup(over);
    const server = await serve(
      {
        guests: () => t.guests,
        state: () => 'online',
        settings: { ...defaults, ...over },
        secret: SECRET,
        commit: 'abc1234',
        bits,
        clock: () => t.time.now,
      },
      0,
      '127.0.0.1',
    );
    open.push(server);
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const post = async (path: string, body: unknown, ip = '198.51.100.1') => {
      const res = await fetch(url + path, {
        method: 'POST',
        headers: ip ? { 'x-real-ip': ip } : {},
        body: typeof body === 'string' ? body : JSON.stringify(body),
      });
      return { code: res.status, json: await res.json() };
    };
    const guest = async (address: string, ip?: string) => {
      const p = (await post('/puzzle', { address }, ip)).json as Puzzle | GuestAnswer;
      if ('state' in p) return p;
      return (await post('/guest', { address, challenge: p.challenge, answer: await solvePuzzle(p) }, ip)).json;
    };
    return { ...t, url, post, guest };
  }

  void it('pays a guest who solved the puzzle, and answers a repeat without paying', async () => {
    const t = await online();
    assert.deepEqual(await t.guest(wallet(1)), yes);
    assert.deepEqual(await t.guest(wallet(1)), yes);
    assert.deepEqual((await t.post('/guest', { address: wallet(1) })).json, yes, 'the reply was lost: ask again');
    assert.equal(t.c.received.get(wallet(1)), 1);
  });

  void it('refuses a missing or wrong answer, bad input, and a visitor Railway does not name', async () => {
    const t = await online({}, 20);
    assert.deepEqual((await t.post('/guest', { address: wallet(1) })).json, no('puzzle'));
    const { challenge } = (await t.post('/puzzle', { address: wallet(1) })).json as Puzzle;
    assert.deepEqual((await t.post('/guest', { address: wallet(1), challenge, answer: '1' })).json, no('puzzle'));
    for (const bad of ['', '[]', '{', 'x'.repeat(2_000), { address: 5 }, { address: '0x12' }])
      assert.deepEqual((await t.post('/guest', bad)).json, no('invalid'));
    for (const ip of ['', '10.1.2.3', '198.51.100.1, 203.0.113.1'])
      assert.deepEqual((await t.post('/puzzle', { address: wallet(1) }, ip)).json, no('unavailable'));
    assert.equal(t.c.signed, 0);
  });

  void it('two addresses of one IPv6 /64 are one visitor', async () => {
    const t = await online();
    for (const n of [1, 2, 3]) assert.deepEqual(await t.guest(wallet(n), `2001:db8:1:2::${n}`), yes);
    assert.deepEqual(await t.guest(wallet(4), '2001:db8:1:2:ffff::9'), no('too-many'));
    assert.deepEqual(await t.guest(wallet(4), '2001:db8:1:3::9'), yes);
  });

  void it('slows down a visitor who asks too often', async () => {
    const t = await online({}, 30);
    const codes: number[] = [];
    for (let i = 0; i < 45; i++) codes.push((await t.post('/puzzle', { address: wallet(1) })).code);
    assert.deepEqual([codes[0], codes[39], codes[40]], [200, 200, 429]);
    assert.equal((await t.post('/puzzle', { address: wallet(1) }, '198.51.100.2')).code, 200);
  });

  void it('/status has the counts, and no wallet and no visitor', async () => {
    const t = await online({ dailyLimit: 5 });
    await t.guest(wallet(1));
    const text = await (await fetch(`${t.url}/status`)).text();
    const r = JSON.parse(text) as GuestReport;
    assert.deepEqual(
      [r.state, r.on, r.guestsToday, r.guestsLeftToday, r.guestsBalanceCanPay],
      ['online', true, 1, 4, 996],
    );
    assert.ok(guestsWelcome(r));
    assert.ok(!/0x[0-9a-f]{8}/i.test(text) && !text.includes('198.51') && !text.includes(net(1)));
    assert.deepEqual(Object.keys(r).sort(), ['commit', 'guestsBalanceCanPay', 'guestsLeftToday', 'guestsToday', 'now', 'on', 'service', 'state']); // prettier-ignore
  });

  void it('logs no address, wallet or hash', async () => {
    const t = await online({ dailyLimit: 1 });
    await t.guest(wallet(1));
    await t.guest(wallet(2));
    assert.ok(t.lines.length > 0);
    for (const line of t.lines) assert.ok(!/0x|198\.51|[0-9a-f]{16}/i.test(line), line);
  });

  void it('/address-check answers only when it is on, and only yes or no', async () => {
    const off = await online();
    assert.equal((await off.post('/address-check', { address: '198.51.100.1' })).code, 404);
    const t = await online({ addressCheck: true });
    assert.deepEqual((await t.post('/address-check', { address: '198.51.100.1' })).json, {
      reported: true,
      same: true,
    });
    assert.deepEqual((await t.post('/address-check', { address: '203.0.113.9' })).json, { reported: true, same: false }); // prettier-ignore
    assert.deepEqual((await t.post('/address-check', { address: '10.0.0.1' }, '10.0.0.1')).json, { reported: false, same: false }); // prettier-ignore
  });

  void it('other paths and methods', async () => {
    const t = await online();
    assert.equal((await fetch(`${t.url}/guest`)).status, 405);
    assert.equal((await fetch(`${t.url}/status`, { method: 'POST' })).status, 405);
    assert.equal((await fetch(`${t.url}/`)).status, 404);
    const pre = await fetch(`${t.url}/guest`, { method: 'OPTIONS' });
    assert.deepEqual([pre.status, pre.headers.get('access-control-allow-headers')], [204, 'content-type']);
  });
});

void describe('what it refuses to start with', () => {
  const good = {
    GUEST_IP_SECRET: SECRET,
    GUEST_ON: 'on',
    RAILWAY_VOLUME_MOUNT_PATH: '/data',
    RAILWAY_DEPLOYMENT_DRAINING_SECONDS: '180',
    PORT: '8080',
  };
  void it('the wallet of the deployer, either bot or the token creator, in any spelling', () => {
    for (const a of [DEPLOYER, BOT_ADDRESS, SERVICE_ADDRESS, CREATOR])
      for (const spelled of [a, a.toLowerCase()])
        assert.match(walletProblem(spelled, spelled) ?? '', /must use its own/, 'even if the settings name it');
    assert.equal(walletProblem(wallet(7), wallet(7)), undefined);
    assert.match(walletProblem(wallet(7), wallet(8)) ?? '', /does not belong/);
    assert.match(walletProblem(wallet(7), '') ?? '', /not set/);
  });
  void it('unsafe settings', () => {
    assert.deepEqual(read(good).problems, []);
    assert.deepEqual(read(good).settings, defaults);
    assert.equal(read({ ...good, GUEST_ON: undefined }).settings.on, false, 'off unless it is turned on');
    for (const bad of [
      { GUEST_ON: 'yes' },
      { GUEST_DAILY_LIMIT: 'ten' },
      { GUEST_DAILY_LIMIT: '-1' },
      { GUEST_IP_SECRET: 'short' },
      { RAILWAY_VOLUME_MOUNT_PATH: undefined },
      { RAILWAY_DEPLOYMENT_DRAINING_SECONDS: '10' },
      { RAILWAY_DEPLOYMENT_OVERLAP_SECONDS: '5' },
      { BOT_PRIVATE_KEY: 'x' },
      { PORT: undefined },
    ])
      assert.equal(read({ ...good, ...bad }).problems.length, 1, JSON.stringify(bad));
  });
});
