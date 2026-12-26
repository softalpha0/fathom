// The guest service: sends a new visitor's browser wallet a little tBNB, once, so that they can try Fathom without
// MetaMask or a faucet (docs/GUEST_WALLET.md).
//
//   node services/guest/run.ts        always on, for Railway
//
// Key: GUEST_WALLET_PRIVATE_KEY, the service's own testnet-only wallet. Never printed; the keys of the deployer, both
// bots and the token's creator are refused.
import { randomBytes } from 'node:crypto';

import { privateKeyToAccount } from 'viem/accounts';

import { acquireLock } from '../../scripts/bots/lock.ts';
import { lifecycle } from '../../scripts/bots/lifecycle.ts';
import type { GuestReport } from '../../web/lib/guest-status.ts';
import { chainId, connect } from './chain.ts';
import { createGuests, type Guests } from './guests.ts';
import { serve } from './http.ts';
import { settings as read, walletProblem } from './settings.ts';
import { openStore } from './store.ts';

const log = (msg: string) => {
  console.log(`${new Date().toISOString()} ${msg}`);
};
/** Stops before anything is sent. The message never contains a key. */
function refuse(...why: string[]): never {
  for (const w of why) log(`refusing to run: ${w}`);
  process.exit(1);
}

const key = `0x${(process.env.GUEST_WALLET_PRIVATE_KEY ?? '').trim().replace(/^0x/i, '')}`;
if (!/^0x[0-9a-fA-F]{64}$/.test(key)) refuse('GUEST_WALLET_PRIVATE_KEY is not set, or is not a private key');
const account = (() => {
  try {
    return privateKeyToAccount(key as `0x${string}`);
  } catch {
    return refuse('GUEST_WALLET_PRIVATE_KEY is not a valid private key');
  }
})();
const wrongWallet = walletProblem(account.address, process.env.GUEST_WALLET_ADDRESS);
if (wrongWallet) refuse(wrongWallet);
const { settings, problems } = read(process.env);
if (problems.length) refuse(...problems);

let state: GuestReport['state'] = 'waiting';
let guests: Guests | undefined;
const life = lifecycle((signal) => {
  state = 'stopping';
  log(`${signal}: finishing the current payment, starting no other`);
});
await serve(
  {
    guests: () => guests,
    state: () => state,
    settings,
    secret: (process.env.GUEST_IP_SECRET ?? '').trim(),
    commit: process.env.RAILWAY_GIT_COMMIT_SHA?.slice(0, 7) ?? null,
  },
  Number(process.env.PORT),
);

const dir = process.env.RAILWAY_VOLUME_MOUNT_PATH ?? '';
const lock = await acquireLock(dir, randomBytes(6).toString('hex'), {
  ...life,
  onWait: () => {
    log('waiting: another copy may still be running');
  },
});
if (!lock) process.exit(0); // told to stop first

while (!life.stopping()) {
  const id = await chainId().catch(() => undefined);
  if (id === 97) break;
  if (id !== undefined) refuse(`the RPC is chain ${id}, not BSC testnet (97)`);
  log('the chain does not answer yet');
  await life.sleep(10_000);
}

try {
  guests = createGuests({
    chain: connect(account),
    store: openStore(dir, settings.reset, account.address.toLowerCase()),
    settings,
    held: lock.held,
    stopping: life.stopping,
    sleep: life.sleep,
    log,
  });
} catch {
  refuse('guests.json on the volume could not be read. It is not replaced, because it says who was paid.');
}
await guests.tick(); // first of all, end what a restart interrupted
if (!life.stopping()) state = 'online';
const { guestsBalanceCanPay, guestsLeftToday } = guests.counts();
log(
  `guests are ${settings.on ? 'on' : 'off'}: ${guestsLeftToday} left today, balance for ${guestsBalanceCanPay ?? '?'}`,
);

while (!life.stopping()) {
  await life.sleep(30_000);
  if (life.stopping()) break;
  if (!lock.held()) {
    log('lost the lock to another copy: restarting');
    process.exit(1);
  }
  await guests.tick().catch(() => {
    log('a routine check failed; trying again in 30 seconds');
  });
}
await guests.idle();
lock.release();
log('done');
process.exit(0);
