// The service's memory, one file on the Railway volume: which wallets were paid, today's count, and the hashes of the
// internet addresses of the last day. Each change is on disk before the next step, so a restart forgets nothing.
import { closeSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, writeSync } from 'node:fs';
import { join } from 'node:path';

import type { Hex } from 'viem';

export interface Payment {
  /**
   * sending: signed and recorded, perhaps sent. The same signed transaction may be sent again, never another one.
   * sent: in a block. failed: it can never be in one; this wallet is still not paid again.
   */
  state: 'sending' | 'sent' | 'failed';
  at: number;
  hash: Hex;
  nonce: number;
  /** The signed transaction, while it may have to be sent again. */
  raw?: Hex;
}
export interface Data {
  version: 1;
  /** By wallet address, lower case. */
  paid: Record<string, Payment | undefined>;
  day: { date: string; count: number };
  /** The last GUEST_RESET that was applied. */
  reset: string;
  visits: { network: string; at: number }[];
  /** The number of the wallet's next transaction, as far as this file knows. An RPC can lag behind it. */
  next: { wallet: string; nonce: number };
}
export interface Store {
  data: Data;
  /** Applies a change and writes it to disk. If the disk fails, the change is undone and this throws. */
  change: (f: (d: Data) => void) => void;
}

export function openStore(dir: string, reset: string, wallet: string): Store {
  const file = join(dir, 'guests.json');
  mkdirSync(dir, { recursive: true });
  let data: Data = { version: 1, paid: {}, day: { date: '', count: 0 }, reset, visits: [], next: { wallet, nonce: 0 } };
  try {
    const read = JSON.parse(readFileSync(file, 'utf8')) as Data;
    // A file that can't be understood is never treated as empty: that would forget who was paid.
    if ((read.version as number) !== 1 || typeof read.paid !== 'object' || !Array.isArray(read.visits))
      throw new Error('guests.json on the volume is not in the expected form');
    data = read.next.wallet === wallet ? read : { ...read, next: { wallet, nonce: 0 } };
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
  }
  const write = (d: Data) => {
    const fd = openSync(`${file}.new`, 'w', 0o600);
    try {
      writeSync(fd, JSON.stringify(d));
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(`${file}.new`, file);
  };
  const store: Store = {
    data,
    change(f) {
      const next = structuredClone(store.data);
      f(next);
      write(next);
      store.data = next;
    },
  };
  return store;
}
