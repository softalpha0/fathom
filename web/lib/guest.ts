// The guest wallet: a key made in this browser and kept in its localStorage, so that a visitor can trade without
// MetaMask. The key is never sent anywhere. Our guest service (services/guest) sends its address a little tBNB, once.
import type { Address, Hex } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';

import { publicClient } from './config';
import { solvePuzzle } from './guest-puzzle';
import type { GuestAnswer, Puzzle, Refusal } from './guest-status';

/** The guest service's public address. Empty: there is none, and the page offers no guest wallet. */
export const GUEST_URL = process.env.NEXT_PUBLIC_GUEST_URL ?? 'https://fathom-guest-production.up.railway.app';
/** Below this a guest is told that gas is low. A first trade costs about 0.0002 tBNB (docs/GUEST_WALLET.md). */
export const GUEST_LOW_GAS = 300_000_000_000_000n; // 0.0003 tBNB

export const STORED_AS = 'fathom-guest-wallet';
interface Stored {
  key: Hex;
  /** It has received its tBNB. Until then the page does not use it, but keeps it: a new try asks for the same address. */
  funded: boolean;
}

export function storedGuest(): Stored | undefined {
  try {
    const g = JSON.parse(localStorage.getItem(STORED_AS) ?? 'null') as Stored | null;
    return g && /^0x[0-9a-f]{64}$/.test(g.key) ? g : undefined;
  } catch {
    return undefined;
  }
}
const save = (g: Stored) => {
  localStorage.setItem(STORED_AS, JSON.stringify(g));
};
/** Deletes the key. Nobody can use that wallet again. */
export const forgetGuest = () => {
  localStorage.removeItem(STORED_AS);
};

const WHY: Record<Refusal, string> = {
  off: 'Guest wallets are switched off right now.',
  empty: 'Our guest wallet service has run out of tBNB for now.',
  'day-full': 'All guest wallets for today are taken. The count starts again at 00:00 UTC.',
  'too-many': 'Your internet connection has already had its 3 guest wallets for today.',
  used: 'This guest wallet cannot get tBNB again.',
  puzzle: 'Our guest wallet service did not accept the answer. Try again.',
  busy: 'Our guest wallet service is busy. Try again in a minute.',
  invalid: 'Our guest wallet service did not understand the request.',
  unavailable: 'Our guest wallet service does not answer right now. Try again in a minute.',
};

/** The service said no. The page then points to the other ways to go on. */
export class GuestRefused extends Error {
  constructor(readonly why: Refusal) {
    super(WHY[why]);
    this.name = 'GuestRefused';
  }
}

async function ask(path: string, body: object): Promise<GuestAnswer | Puzzle> {
  try {
    const res = await fetch(GUEST_URL + path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(75_000), // the service waits up to 45 seconds for a transaction
    });
    return (await res.json()) as GuestAnswer | Puzzle;
  } catch {
    return { state: 'refused', why: 'unavailable' };
  }
}

/** A try that did not finish, for example because the page was refreshed. It can go on even when no new guest can start. */
export const guestPending = () => storedGuest()?.funded === false;

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const hasGas = (address: Address) => publicClient.getBalance({ address }).then((b) => b > 0n, () => false); // prettier-ignore

/** Makes a guest wallet, or goes on with the one a last try left, and waits until it has its tBNB. */
export async function startGuest(step: (s: string) => void): Promise<void> {
  step('Making a wallet in this browser…');
  const guest = storedGuest() ?? { key: generatePrivateKey(), funded: false };
  // Saved before its address is sent: a refresh from here on asks again for the same address, which is paid once.
  save(guest);
  const { address } = privateKeyToAccount(guest.key);
  const until = Date.now() + 150_000;
  let silent = 0;
  for (;;) {
    if (await hasGas(address)) {
      save({ ...guest, funded: true });
      return;
    }
    step('Asking our service for a little tBNB…');
    let answer = await ask('/puzzle', { address });
    if ('challenge' in answer) {
      step('Your browser is solving a small puzzle, which keeps scripts away…');
      answer = await ask('/guest', { address, challenge: answer.challenge, answer: await solvePuzzle(answer) });
    }
    if ('challenge' in answer) throw new GuestRefused('invalid');
    if (answer.state === 'refused' && !['busy', 'puzzle', 'unavailable'].includes(answer.why)) {
      // This address was not paid and has nothing, so its key is not kept: a kept key means tBNB may be on its way.
      const balance = await publicClient.getBalance({ address }).catch(() => undefined);
      if (balance === 0n) forgetGuest();
      throw new GuestRefused(answer.why);
    }
    // One lost reply is not the end: the tBNB may be on its way.
    if (answer.state === 'refused' && answer.why === 'unavailable') silent++;
    if (Date.now() > until || silent > 1) throw new GuestRefused(answer.state === 'refused' ? answer.why : 'busy');
    step('Waiting for the tBNB to arrive…');
    await wait(3_000);
  }
}
