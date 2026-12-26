// Solves the guest service's puzzle in the browser: counts up until the hash starts with enough zero bits. It pauses
// regularly, so the page stays usable; a phone needs a few seconds.
import { sha256, stringToBytes } from 'viem';

import type { Puzzle } from './guest-status.ts';

export async function solvePuzzle({ challenge, bits }: Puzzle, signal?: AbortSignal): Promise<string> {
  if (bits > 24) throw new Error('This puzzle is too hard for a browser.');
  let pause = Date.now() + 30;
  for (let n = 0; ; n++) {
    const hash = sha256(stringToBytes(`${challenge}.${n}`), 'bytes');
    const first = ((hash[0] << 24) | (hash[1] << 16) | (hash[2] << 8) | hash[3]) >>> 0;
    if (Math.clz32(first) >= bits) return String(n);
    if (n % 256 === 0 && Date.now() > pause) {
      signal?.throwIfAborted();
      await new Promise((r) => setTimeout(r));
      pause = Date.now() + 30;
    }
  }
}
