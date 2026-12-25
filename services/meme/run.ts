// The Four.meme market service: keeps the price feed's history going, settles closed batches, and answers a visitor's
// order with one small order on the other side. An ordinary caller with no special rights (docs/MEME_SERVICE.md).
//
//   node services/meme/run.ts        always on, with /status, for Railway
//
// Key: MEME_BOT_PRIVATE_KEY, the service's own testnet-only wallet. Never printed; any other wallet's key is refused.
import { randomBytes } from 'node:crypto';

import { privateKeyToAccount } from 'viem/accounts';

import { acquireLock, type Lock } from '../../scripts/bots/lock.ts';
import { lifecycle } from '../../scripts/bots/lifecycle.ts';
import { envKey, publicClient } from '../../scripts/lib/chain.ts';
import { connectService } from './chain.ts';
import { POLL_MS } from './config.ts';
import { railwayProblems, walletProblem } from './guards.ts';
import { createService } from './service.ts';
import { newLive, serveStatus } from './status.ts';

const log = (msg: string) => {
  console.log(`${new Date().toISOString()} ${msg}`);
};
/** Stops before anything is sent. The message never contains a key. */
function refuse(...why: string[]): never {
  for (const w of why) log(`refusing to run: ${w}`);
  process.exit(1);
}

if (!process.env.MEME_BOT_PRIVATE_KEY) refuse('MEME_BOT_PRIVATE_KEY is not set');
const key = envKey('MEME_BOT_PRIVATE_KEY');
const me = privateKeyToAccount(key).address;
const wrongWallet = walletProblem(me);
if (wrongWallet) refuse(wrongWallet);
const problems = railwayProblems(process.env);
if (problems.length) refuse(...problems);

const instance = randomBytes(6).toString('hex');
const live = newLive(me, instance, process.env.RAILWAY_GIT_COMMIT_SHA?.slice(0, 7) ?? null);
const life = lifecycle((signal) => {
  live.state = 'stopping';
  log(`${signal}: finishing the current transaction, starting no other`);
});
await serveStatus(live, Number(process.env.PORT));

// One copy per wallet, across redeploys. Unlike the BNB bot there are no GitHub runs of this one to wait for.
const lock: Lock | undefined = await acquireLock(process.env.RAILWAY_VOLUME_MOUNT_PATH ?? '', instance, {
  ...life,
  onWait: (holder) => {
    log(`waiting for the lock: held by ${holder}`);
  },
});
if (!lock) process.exit(0); // told to stop first

/** Retries until it works, so an RPC failure at the start does not end the service. Undefined if told to stop. */
async function patiently<T>(what: string, f: () => Promise<T | undefined>): Promise<T | undefined> {
  while (!life.stopping()) {
    try {
      const result = await f();
      if (result !== undefined) return result;
      log(`${what}: not yet`);
    } catch (e) {
      log(`${what}: ${(e as Error).message.split('\n')[0]}`);
    }
    await life.sleep(10_000);
  }
  return undefined;
}
await patiently('waiting until no transaction of this wallet is pending', async () => {
  const [mined, all] = await Promise.all([
    publicClient.getTransactionCount({ address: me, blockTag: 'latest' }),
    publicClient.getTransactionCount({ address: me, blockTag: 'pending' }),
  ]);
  return all > mined ? undefined : true;
});
const connected = await patiently('connecting', () => connectService(key, life, lock.held));

if (connected) {
  const service = createService({ ...connected, live, log, stopping: life.stopping });
  if (!life.stopping()) live.state = 'starting';
  log(`service ${me}, always on`);

  // A round that never ends would leave a service that is up but does nothing. Exiting with an error restarts it.
  let roundStarted = Date.now();
  setInterval(() => {
    if (Date.now() - roundStarted < 15 * 60_000) return;
    log('a round has been running for 15 minutes: restarting');
    process.exit(1);
  }, 60_000).unref();

  while (!life.stopping()) {
    roundStarted = Date.now();
    if (!lock.held()) {
      log('lost the lock to another copy: restarting');
      process.exit(1);
    }
    const ok = await service.pass();
    if (ok && live.state === 'starting') live.state = 'online';
    void service.background();
    await life.sleep(POLL_MS);
  }
  await connected.idle(); // a transaction a background job has already started
}
lock.release();
log('done');
process.exit(0);
