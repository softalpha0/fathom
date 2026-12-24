// The demo bot's public facts, shared by the site and the scripts. Nothing here is secret.

/** The bot's own wallet: an ordinary address, public like any trader's. The bot refuses to run with any other key. */
export const BOT_ADDRESS = '0xc70480a285035C5B630561e2945b8F57749c80aC';

/**
 * The always-on bot's /status address on Railway. If it is empty, the site and `pnpm health` look at the GitHub
 * Actions runs instead.
 */
export const BOT_STATUS_URL: string = 'https://fathom-bot-production-c8eeb2e3.up.railway.app/status';

export const BOT_SERVICE = 'fathom-demo-bot';

/** What /status answers. Times are ISO strings from the bot's clock. */
export interface BotReport {
  service: typeof BOT_SERVICE;
  /** waiting: another copy may still be running, so this one sends nothing yet. */
  state: 'waiting' | 'starting' | 'online' | 'stopping';
  /** Random per start; tells one copy of the bot from another. */
  instance: string;
  commit: string | null;
  address: string;
  now: string;
  startedAt: string;
  /** The last time a poll ran to its end. */
  lastPollAt: string | null;
  lastSettled: { batch: string; at: string } | null;
  lastOrder: { batch: string; at: string } | null;
  /** False when the wallet has too little tBNB to trade. Null until the first reading. */
  hasGas: boolean | null;
  /**
   * The last time the bot could read its own balance, to top it up. Null until then. Old while Zama's testnet is slow,
   * which does not stop the bot from trading, so it says nothing about being online.
   */
  balanceReadAt: string | null;
  usage: { rssMb: number; peakRssMb: number; cpuSeconds: number };
}

const FRESH_MS = 3 * 60_000; // a poll every 10 s, plus time to encrypt and to wait for transactions

/** Online means polling now, by the bot's own clock: a stuck bot is not online. */
export const isPolling = (r: BotReport) =>
  r.state === 'online' && r.lastPollAt !== null && Date.parse(r.now) - Date.parse(r.lastPollAt) < FRESH_MS;

export const isBotReport = (x: unknown): x is BotReport =>
  typeof x === 'object' && x !== null && (x as { service?: unknown }).service === BOT_SERVICE;
