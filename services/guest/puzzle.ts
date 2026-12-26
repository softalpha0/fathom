// A small puzzle the visitor's browser solves, to slow down scripts. The service stores nothing for it: the challenge
// carries its own signature. It is tied to one wallet address, which is paid once at most, so reusing one gains nothing.
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

import type { Puzzle } from '../../web/lib/guest-status.ts';
import { PUZZLE_BITS, PUZZLE_MS } from './config.ts';

const sign = (secret: string, text: string) => createHmac('sha256', secret).update(`puzzle:${text}`).digest('hex');

export function newPuzzle(secret: string, address: string, now: number, bits = PUZZLE_BITS): Puzzle {
  const text = `${address.toLowerCase()}.${now + PUZZLE_MS}`;
  return { challenge: `${text}.${sign(secret, text)}`, bits };
}

export function zeroBits(hash: Uint8Array): number {
  let n = 0;
  for (const byte of hash) {
    if (byte !== 0) return n + Math.clz32(byte) - 24;
    n += 8;
  }
  return n;
}

export function solved(
  secret: string,
  address: string,
  challenge: unknown,
  answer: unknown,
  now: number,
  bits = PUZZLE_BITS,
): boolean {
  if (typeof challenge !== 'string' || typeof answer !== 'string') return false;
  if (challenge.length > 200 || !/^\d{1,16}$/.test(answer)) return false;
  const [who, until, mac, ...rest] = challenge.split('.');
  if (rest.length || who !== address.toLowerCase() || !/^\d+$/.test(until) || !/^[0-9a-f]{64}$/.test(mac)) return false;
  if (!timingSafeEqual(Buffer.from(mac), Buffer.from(sign(secret, `${who}.${until}`)))) return false;
  if (Number(until) < now) return false;
  return zeroBits(createHash('sha256').update(`${challenge}.${answer}`).digest()) >= bits;
}
