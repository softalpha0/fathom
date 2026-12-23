// pnpm bots: the demo bot. An ordinary trader with no special rights: it uses the same public functions as any
// visitor, from its own wallet, with its own vault balance.
//
//   - Settles every closed batch that has orders, as soon as it closes. Anyone may do this; the bot just does it
//     promptly, because a batch can only settle while the feed is still inside that batch's ladder.
//   - When someone else has an order in the current batch, places one small order on the other side, so a visitor's
//     order has something to match against. Never more than one order per side per batch (the contract refuses a
//     second one too). Its sizes are encrypted like everyone else's.
//   - Keeps its own vault balance topped up from the open-mint test tokens.
//
// Modes:  pnpm bots              loop for BOT_MINUTES (default 55), polling every 10 s
//         pnpm bots --once       one pass, for a scheduler
//         pnpm bots --forever    no end, with /status: the always-on bot on Railway (docs/BOTS.md)
//
// Key: BOT_PRIVATE_KEY, the bot's own testnet-only wallet. Never printed; any other wallet's key is refused.
// One bot at a time: see lock.ts (redeploys) and guards.ts (Railway against GitHub Actions or a local run).
import { randomBytes } from 'node:crypto';

import type { Address, Hex } from 'viem';
import { parseEther } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';

import { type BotReport, BOT_SERVICE } from '../../web/lib/bot-status.ts';
import { connectKey, envKey, publicClient } from '../lib/chain.ts';
import {
  chainNow,
  decrypt,
  deposit,
  encryptOrder,
  loadDeployment,
  read,
  sendOrder,
  TOKENS,
  type Party,
} from '../demo/lib.ts';
import { alwaysOnBot, railwayProblems, statusUrl, waitForOtherBots, walletProblem } from './guards.ts';
import { lifecycle, Stopping } from './lifecycle.ts';
import { acquireLock, type Lock } from './lock.ts';
import { PASS_MS, passLimit, type PassLimit } from './pass-limit.ts';
import { serveStatus } from './status.ts';

const forever = process.argv.includes('--forever');
const once = process.argv.includes('--once');
const MINUTES = Number(process.env.BOT_MINUTES ?? 55);
const POLL_MS = 10_000;
const LOOKBACK = BigInt(process.env.BOT_LOOKBACK ?? 24); // closed batches checked for settlement: 2 hours
const SIZE = 100_000n; // 0.1 cWBNBMock per counter-order
const BUY_TICK = 255; // a buy above the top tick is always eligible
const SELL_TICK = 0; // a sell at tick 0 is always eligible
const MIN_LEFT = 45n; // seconds left in a batch to still place a counter-order
const LOW = { base: 1_000_000n, quote: 1_000_000_000n }; // top up below 1 cWBNBMock / 1,000 cUSDCMock
const TOP_UP = { base: 3_000_000n, quote: 3_000_000_000n };
const MIN_TBNB = parseEther('0.01');

const log = (msg: string) => {
  console.log(`${new Date().toISOString()} ${msg}`);
};

/** Stops before anything is sent. The message never contains a key. */
function refuse(...why: string[]): never {
  for (const w of why) log(`refusing to run: ${w}`);
  process.exit(1);
}

const { vault, market, deployer } = loadDeployment();
if (!process.env.BOT_PRIVATE_KEY) refuse('BOT_PRIVATE_KEY is not set (see docs/BOTS.md)');
const key = envKey('BOT_PRIVATE_KEY');
const me = privateKeyToAccount(key).address;
const wrongWallet = walletProblem(me, deployer);
if (wrongWallet) refuse(wrongWallet);

const live: Omit<BotReport, 'now' | 'usage'> = {
  service: BOT_SERVICE,
  state: 'waiting',
  instance: randomBytes(6).toString('hex'),
  commit: process.env.RAILWAY_GIT_COMMIT_SHA?.slice(0, 7) ?? null,
  address: me,
  startedAt: new Date().toISOString(),
  lastPollAt: null,
  lastSettled: null,
  lastOrder: null,
  hasGas: null,
};
const life = lifecycle((signal) => {
  live.state = 'stopping';
  log(`${signal}: finishing the current transaction, starting no other`);
});
let lock: Lock | undefined;
function finish(why: string): never {
  lock?.release();
  log(why);
  process.exit(0);
}

/** Sent, but not in a block yet. */
const inFlight = async () => {
  const [mined, all] = await Promise.all([
    publicClient.getTransactionCount({ address: me, blockTag: 'latest' }),
    publicClient.getTransactionCount({ address: me, blockTag: 'pending' }),
  ]);
  return all > mined;
};

const url = statusUrl();
let limit: PassLimit | undefined; // for every run but the always-on bot
if (forever) {
  const problems = railwayProblems(process.env);
  if (problems.length) refuse(...problems);
  await serveStatus(live, Number(process.env.PORT));
  lock = await acquireLock(process.env.RAILWAY_VOLUME_MOUNT_PATH ?? '', live.instance, {
    ...life,
    onWait: (holder) => {
      log(`waiting for the lock: held by ${holder}`);
    },
  });
  await waitForOtherBots({ ...life, url, instance: live.instance, log, inFlight });
  if (life.stopping()) finish('stopped before trading');
  live.state = 'starting';
} else if (url) {
  limit = passLimit(() => {
    log(`this pass took ${PASS_MS / 60_000} minutes, the most one may take: leaving, so the always-on bot can start`);
    process.exit(1);
  });
  const askedAt = Date.now();
  const other = await alwaysOnBot(url);
  if (other.state === 'up') refuse(`the always-on bot is running (${url}). Two bots must not share a wallet.`);
  if (other.state === 'unknown') refuse(`${url} did not answer clearly, so the always-on bot may still be running`);
  limit.start(askedAt);
}
const maySend = () => (lock?.held() ?? true) && (limit?.maySend() ?? true);

/** The always-on bot waits out an RPC failure at the start; a short run just fails. */
async function start(): Promise<Party> {
  for (;;) {
    try {
      return await connectKey(key, { allowEmpty: true, maySend });
    } catch (e) {
      if (!forever) throw e;
      if (life.stopping()) finish('stopped before trading');
      log(`cannot start yet: ${(e as Error).message.split('\n')[0]}`);
      await life.sleep(30_000);
    }
  }
}
const bot = await start();
bot.send = life.guard(bot.send, maySend);
log(`bot ${me} on market ${market.address}, ${forever ? 'always on' : once ? 'one pass' : `${MINUTES} min`}`);

/** `send` simulates first, so a refusal (for example PriceOutsideLadder) costs no gas: log it and go on. */
async function trySend(fn: string, args: readonly unknown[], label: string) {
  try {
    await bot.send(market.address, market.abi, fn, args, label);
    return true;
  } catch (e) {
    log(`skip ${label}: ${(e as { shortMessage?: string }).shortMessage ?? (e as Error).message.split('\n')[0]}`);
    return false;
  }
}

async function settleClosed() {
  const current = await read<bigint>(market, 'currentBatch');
  for (let b = current - 1n; b >= 0n && b >= current - LOOKBACK && !life.stopping(); b--) {
    const [settled, , buys, sells] = await read<[boolean, bigint, bigint[], bigint[]]>(market, 'batchInfo', [b]);
    if (settled || buys.length + sells.length === 0) continue;
    if (await trySend('settle', [b], `settle batch ${b} (${buys.length} buys, ${sells.length} sells)`)) {
      live.lastSettled = { batch: b.toString(), at: new Date().toISOString() };
      log(`settled batch ${b}`);
    }
  }
}

// Orders are encrypted ahead of time: encryption takes longer than a batch's last minute.
const ready: { buy?: Awaited<ReturnType<typeof encryptOrder>>; sell?: Awaited<ReturnType<typeof encryptOrder>> } = {};
async function prepare() {
  if (life.stopping()) return;
  ready.buy ??= await encryptOrder(bot, market, SIZE, BUY_TICK);
  ready.sell ??= await encryptOrder(bot, market, SIZE, SELL_TICK);
}

async function counterOrders() {
  const batch = await read<bigint>(market, 'currentBatch');
  const left = (await read<bigint>(market, 'batchClosesAt', [batch])) - (await chainNow());
  const [, , buys, sells] = await read<[boolean, bigint, bigint[], bigint[]]>(market, 'batchInfo', [batch]);
  const others = async (ids: bigint[]) => {
    let n = 0;
    for (const id of ids) {
      const [trader] = await read<[Address, bigint, boolean, boolean]>(market, 'orderInfo', [id]);
      if (trader.toLowerCase() !== me.toLowerCase()) n++;
    }
    return n;
  };
  // Someone else buys: the bot sells, and the other way round.
  for (const [theirs, isBuy] of [
    [buys, false],
    [sells, true],
  ] as const) {
    if ((await others(theirs)) === 0) continue;
    if (await read<boolean>(market, 'hasOrdered', [batch, me, isBuy])) continue;
    if (left < MIN_LEFT) {
      log(`batch ${batch}: ${left} s left, too late for a counter-order`);
      continue;
    }
    await prepare();
    const order = isBuy ? ready.buy : ready.sell;
    if (!order) continue;
    try {
      const placed = await sendOrder(
        bot,
        `counter-order: ${isBuy ? 'buy' : 'sell'} in batch ${batch}`,
        market,
        isBuy,
        order,
      );
      live.lastOrder = { batch: placed.batch.toString(), at: new Date().toISOString() };
      log(`batch ${placed.batch}: ${isBuy ? 'buy' : 'sell'} order ${placed.id} placed`);
    } catch (e) {
      log(`counter-order refused: ${(e as Error).message.split('\n')[0]}`);
    }
    if (isBuy) ready.buy = undefined;
    else ready.sell = undefined;
  }
}

async function topUp() {
  const tbnb = await publicClient.getBalance({ address: me });
  live.hasGas = tbnb >= MIN_TBNB;
  if (tbnb < MIN_TBNB) log(`LOW tBNB: ${Number(tbnb) / 1e18} (needs at least ${Number(MIN_TBNB) / 1e18})`);
  for (const asset of ['base', 'quote'] as const) {
    const h = await read<Hex>(vault, 'balanceOf', [me, TOKENS[asset].wrapper]);
    const balance = BigInt(h) === 0n ? 0n : await decrypt(bot, h, vault.address);
    if (balance >= LOW[asset]) continue;
    log(`${TOKENS[asset].name} vault balance ${balance} is low: depositing ${TOP_UP[asset]}`);
    await deposit(bot, 'bot', vault, asset, TOP_UP[asset]);
  }
}

async function pass() {
  await settleClosed();
  await counterOrders();
}

if (once) {
  await topUp();
  await pass();
  finish('done');
}

const HUNG_MS = 15 * 60_000;
let passStarted = Date.now();
if (forever)
  // A pass that never ends would leave a bot that is up but does nothing. Exiting with an error restarts it.
  setInterval(() => {
    if (Date.now() - passStarted < HUNG_MS) return;
    log('a poll has been running for 15 minutes: restarting');
    process.exit(1);
  }, 60_000).unref();

const end = forever ? Infinity : Date.now() + MINUTES * 60_000;
let lastTopUp = 0;
while (Date.now() < end && !life.stopping()) {
  passStarted = Date.now();
  if (lock && !lock.held()) {
    log('lost the lock to another copy of the bot: restarting');
    process.exit(1);
  }
  if (limit) {
    if ((await alwaysOnBot(url)).state !== 'stopped')
      finish('the always-on bot is up, or may be: leaving the wallet to it');
    limit.start(passStarted);
  }
  try {
    if (Date.now() - lastTopUp > 15 * 60_000) {
      await topUp();
      lastTopUp = Date.now();
    }
    await pass();
    await prepare();
    live.lastPollAt = new Date().toISOString();
    if (live.state === 'starting') live.state = 'online';
  } catch (e) {
    // One failed read or send must not end the run: log it and try again on the next poll.
    if (!(e instanceof Stopping)) log(`error: ${(e as Error).message.split('\n')[0]}`);
  }
  await life.sleep(POLL_MS);
}
finish('done');
