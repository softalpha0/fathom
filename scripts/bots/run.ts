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
// What it does is in trader.ts. Nothing here waits for Zama's relayer: a slow one delays top-ups, not trading.
//
// Modes:  pnpm bots              loop for BOT_MINUTES (default 55), polling every 10 s
//         pnpm bots --once       one pass, for a scheduler
//         pnpm bots --forever    no end, with /status: the always-on bot on Railway (docs/BOTS.md)
//
// Key: BOT_PRIVATE_KEY, the bot's own testnet-only wallet. Never printed; any other wallet's key is refused.
// One bot at a time: see lock.ts (redeploys) and guards.ts (Railway against GitHub Actions or a local run).
import { randomBytes } from 'node:crypto';

import type { Address, Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';

import { type BotReport, BOT_SERVICE } from '../../web/lib/bot-status.ts';
import { connectKey, envKey, publicClient } from '../lib/chain.ts';
import {
  chainNow,
  decrypt,
  deposit,
  encryptDeposit,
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
import { createTrader } from './trader.ts';

const forever = process.argv.includes('--forever');
const once = process.argv.includes('--once');
const MINUTES = Number(process.env.BOT_MINUTES ?? 55);
const POLL_MS = 10_000;
const SIZE = 100_000n; // 0.1 cWBNBMock per counter-order
const BUY_TICK = 255; // a buy above the top tick is always eligible
const SELL_TICK = 0; // a sell at tick 0 is always eligible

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
  balanceReadAt: null,
};
let cancelBackground: () => void = () => undefined;
const life = lifecycle((signal) => {
  live.state = 'stopping';
  cancelBackground();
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

const trader = createTrader({
  me,
  live,
  log,
  stopping: life.stopping,
  chain: {
    now: chainNow,
    gas: () => publicClient.getBalance({ address: me }),
    currentBatch: () => read<bigint>(market, 'currentBatch'),
    closesAt: (b) => read<bigint>(market, 'batchClosesAt', [b]),
    batch: async (b) => {
      const [settled, , buys, sells] = await read<[boolean, bigint, bigint[], bigint[]]>(market, 'batchInfo', [b]);
      return { settled, buys, sells };
    },
    trader: async (id) => (await read<[Address, bigint, boolean, boolean]>(market, 'orderInfo', [id]))[0],
    hasOrdered: (b, isBuy) => read<boolean>(market, 'hasOrdered', [b, me, isBuy]),
    settle: async (b, label) => {
      await bot.send(market.address, market.abi, 'settle', [b], label);
    },
    place: (isBuy, encrypted, label) =>
      sendOrder(bot, label, market, isBuy, encrypted as Awaited<ReturnType<typeof encryptOrder>>),
    balanceHandle: (asset) => read<Hex>(vault, 'balanceOf', [me, TOKENS[asset].wrapper]),
    deposit: (asset, amount, encrypted) =>
      deposit(bot, 'bot', vault, asset, amount, encrypted as Awaited<ReturnType<typeof encryptDeposit>>),
  },
  relayer: {
    encryptOrder: (isBuy, signal) => encryptOrder(bot, market, SIZE, isBuy ? BUY_TICK : SELL_TICK, signal),
    decryptBalance: (handle, signal) => decrypt(bot, handle, vault.address, signal),
    encryptDeposit: (amount, signal) => encryptDeposit(bot, vault, amount, signal),
  },
});
cancelBackground = trader.cancel;
if (life.stopping()) trader.cancel();

if (once) {
  await trader.checkGas();
  // Settles first. Then, one after the other, what a loop does beside its rounds. Each has a time limit.
  await trader.round();
  await trader.encryptOrders();
  await trader.round();
  await trader.checkBalance();
  while (trader.depositsLeft() > 0 && !life.stopping()) await trader.depositOne();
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
let lastGasCheck = 0;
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
    if (Date.now() - lastGasCheck > 15 * 60_000) {
      await trader.checkGas();
      lastGasCheck = Date.now();
    }
    await trader.round();
    live.lastPollAt = new Date().toISOString();
    if (live.state === 'starting') live.state = 'online';
  } catch (e) {
    // One failed read or send must not end the run: log it and try again on the next poll.
    if (!(e instanceof Stopping)) log(`error: ${(e as Error).message.split('\n')[0]}`);
  }
  trader.background();
  await life.sleep(POLL_MS);
}
finish('done');
