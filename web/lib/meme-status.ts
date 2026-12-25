// The Four.meme market service's public facts, shared by the site and services/meme. Nothing here is secret.

export const MEME_SERVICE = 'fathom-meme-service';

/** The service's /status address. Empty while the service is not running: the page then says so. */
export const MEME_STATUS_URL: string = 'https://fathom-meme-production.up.railway.app/status';

/** What /status answers. Times are ISO strings from the service's clock. */
export interface MemeReport {
  service: typeof MEME_SERVICE;
  /** waiting: another copy may still be running, so this one sends nothing yet. */
  state: 'waiting' | 'starting' | 'online' | 'stopping';
  /** Random per start; tells one copy from another. */
  instance: string;
  commit: string | null;
  address: string;
  now: string;
  startedAt: string;
  /** The last round in which nothing failed. Older than about 3 minutes: not online, whatever `state` says. */
  lastPollAt: string | null;
  lastUpdate: { at: string } | null;
  lastSettled: { batch: string; at: string } | null;
  lastOrder: { batch: string; at: string } | null;
  /** False: too little tBNB, so it only calls update(). Null until the first reading. */
  hasGas: boolean | null;
  /** Can it read its own balances? `failing` if either can't be read; it stops top-ups only. Null until the first try. */
  decryption: 'ok' | 'failing' | null;
  usage: { rssMb: number; cpuSeconds: number };
}

const FRESH_MS = 3 * 60_000;

export type ServiceState = 'online' | 'starting' | 'offline' | 'out-of-gas' | 'unknown';

/** What a trader needs to know: will someone take the other side? */
export function serviceStateOf(r: unknown): ServiceState {
  if (typeof r !== 'object' || r === null || (r as { service?: unknown }).service !== MEME_SERVICE) return 'unknown';
  const x = r as MemeReport;
  if (x.state === 'waiting' || x.state === 'starting') return 'starting';
  const polling = x.lastPollAt !== null && Date.parse(x.now) - Date.parse(x.lastPollAt) < FRESH_MS;
  if (x.state !== 'online' || !polling) return 'offline';
  return x.hasGas === false ? 'out-of-gas' : 'online';
}
