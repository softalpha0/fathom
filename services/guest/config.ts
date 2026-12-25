// The guest service's fixed limits. What the owner can change without new code is in settings.ts.
import { parseEther } from 'viem';

/** What each guest gets. A first trade costs about 0.0002 tBNB at 0.1 gwei (docs/GUEST_WALLET.md). */
export const AMOUNT = parseEther('0.001');
export const GAS = 21_000n; // a plain transfer
/** Above this gas price nothing is sent: AMOUNT would no longer cover a trade. */
export const MAX_GAS_PRICE = 1_000_000_000n; // 1 gwei
export const PER_ADDRESS = 3; // guests per internet address in DAY_MS
export const DAY_MS = 24 * 60 * 60_000;
export const PUZZLE_BITS = 16; // about 65,000 hashes on average
export const PUZZLE_MS = 5 * 60_000;
export const MAX_WAITING = 10; // requests waiting for their turn
export const REQUESTS_PER_MINUTE = 40; // per internet address; the page asks every 3 seconds at most
export const CONFIRM_MS = 45_000; // how long one request waits for its transaction
export const MIN_SECRET = 32; // characters
