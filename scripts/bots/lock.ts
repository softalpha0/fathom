// One bot per wallet, across redeploys: a lock file on the Railway volume, which outlives each container.
//
// Railway stops the old deployment before a new one can mount the same volume. The lock does not rely on that: a new
// copy trades only once the old one has released the file, or has not touched it for EXPIRY_MS. The holder touches it
// every BEAT_MS and stops sending if it could not for HELD_MS, which is shorter, so the two never overlap.
import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const EXPIRY_MS = 120_000;
export const HELD_MS = 80_000;
const BEAT_MS = 5_000;

export interface Lock {
  /** True while this copy may send transactions. */
  held: () => boolean;
  release: () => void;
}

interface Options {
  sleep: (ms: number) => Promise<void>;
  stopping: () => boolean;
  onWait?: (holder: string) => void;
  /** Shorter times, for tests. */
  expiryMs?: number;
  heldMs?: number;
  beatMs?: number;
  settleMs?: number;
}

/** Waits for the lock. Undefined if the bot was told to stop first. */
export async function acquireLock(dir: string, instance: string, o: Options): Promise<Lock | undefined> {
  const { expiryMs = EXPIRY_MS, heldMs = HELD_MS, beatMs = BEAT_MS, settleMs = 2_000 } = o;
  const file = join(dir, 'bot.lock');
  mkdirSync(dir, { recursive: true });
  const read = () => {
    try {
      return readFileSync(file, 'utf8');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw e;
    }
  };
  const mine = () => read()?.startsWith(`${instance} `) === true;

  // Age is measured by watching the file change, not by comparing clocks: the two copies may be on two machines.
  let seen: string | undefined;
  let since = Date.now();
  for (;;) {
    if (o.stopping()) return undefined;
    const now = read();
    if (now !== seen) {
      seen = now;
      since = Date.now();
      if (now !== undefined) o.onWait?.(now.split(' ')[0]);
    }
    if (now !== undefined && Date.now() - since < expiryMs) {
      await o.sleep(Math.min(beatMs, 1_000));
      continue;
    }
    if (now !== undefined) unlinkSync(file); // its holder is gone
    try {
      writeFileSync(file, `${instance} 0`, { flag: 'wx' });
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'EEXIST') continue;
      throw e;
    }
    // Two copies may both have seen a dead lock and replaced it: the last to write keeps it.
    await o.sleep(settleMs);
    if (mine()) break;
  }

  let beats = 0;
  let lastBeat = Date.now();
  let lost = false;
  const timer = setInterval(() => {
    try {
      if (!mine()) {
        lost = true;
        clearInterval(timer);
        return;
      }
      writeFileSync(file, `${instance} ${++beats}`);
      lastBeat = Date.now();
    } catch {
      // The volume did not answer: held() turns false if this goes on.
    }
  }, beatMs);
  return {
    held: () => !lost && Date.now() - lastBeat < heldMs,
    release: () => {
      clearInterval(timer);
      if (!lost && mine()) unlinkSync(file);
      lost = true;
    },
  };
}
