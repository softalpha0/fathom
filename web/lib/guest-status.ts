// The guest service's public facts, shared by the site and services/guest. Nothing here is secret.

export const GUEST_SERVICE = 'fathom-guest-service';

/** What GET /status answers. It names no visitor and no wallet. */
export interface GuestReport {
  service: typeof GUEST_SERVICE;
  /** waiting: another copy may still be running, or a payment is being checked, so nothing new is sent. */
  state: 'waiting' | 'online' | 'stopping';
  /** The GUEST_ON setting. */
  on: boolean;
  commit: string | null;
  now: string;
  /** Since 00:00 UTC, or since the last reset. */
  guestsToday: number;
  guestsLeftToday: number;
  /** Null until the balance has been read. */
  guestsBalanceCanPay: number | null;
}

/** Why the service did not pay. The site has words for each (lib/guest-words.ts). */
export type Refusal =
  | 'off'
  | 'empty'
  | 'day-full'
  | 'too-many' // from this internet address
  | 'used' // the address is not new and empty
  | 'puzzle' // missing, wrong or expired
  | 'busy'
  | 'invalid'
  | 'unavailable';

export type GuestAnswer = { state: 'sent' } | { state: 'sending' } | { state: 'refused'; why: Refusal };

export interface Puzzle {
  challenge: string;
  /** The hash of `${challenge}.${answer}` must start with this many zero bits. */
  bits: number;
}

/** Will a new guest get tBNB right now? */
export function guestsWelcome(r: unknown): boolean {
  if (typeof r !== 'object' || r === null || (r as { service?: unknown }).service !== GUEST_SERVICE) return false;
  const x = r as GuestReport;
  return x.state !== 'stopping' && x.on && x.guestsLeftToday > 0 && (x.guestsBalanceCanPay ?? 0) > 0;
}
