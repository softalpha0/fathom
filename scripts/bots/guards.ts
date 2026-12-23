// What must be true before the bot may send anything: the right wallet, the right host settings, and no other bot.
//
// Railway and GitHub Actions can't share a lock file, so each announces itself before it looks for the other:
//   - the Railway bot's /status is public before it asks GitHub whether a run is in progress;
//   - a GitHub run is listed as in progress before it asks /status.
// Whichever starts second sees the first. A GitHub run also asks again on every poll, leaves if Railway is up, and
// can't act on one answer for longer than pass-limit.ts allows.
import { BOT_ADDRESS, BOT_STATUS_URL, isBotReport } from '../../web/lib/bot-status.ts';
import { OTHER_BOT_MAX_MS } from './pass-limit.ts';

const RUNS_URL = 'https://api.github.com/repos/softalpha0/fathom/actions/workflows/bots.yml/runs?per_page=10';
export const MIN_DRAINING_SECONDS = 180;

type Fetch = typeof fetch;
type Env = Record<string, string | undefined>;

export const statusUrl = (env: Env = process.env) => env.BOT_STATUS_URL ?? BOT_STATUS_URL;

/** The bot trades from its own wallet only. Returns what is wrong, without repeating any key. */
export function walletProblem(address: string, deployer: string): string | undefined {
  if (address.toLowerCase() === deployer.toLowerCase())
    return 'BOT_PRIVATE_KEY is the deployer key. The bot must use its own wallet.';
  if (address.toLowerCase() !== BOT_ADDRESS.toLowerCase())
    return `BOT_PRIVATE_KEY belongs to ${address}, not to the bot wallet ${BOT_ADDRESS}.`;
  return undefined;
}

/** Railway settings the always-on mode depends on. Without them two copies could run, or one could be cut off. */
export function railwayProblems(env: Env): string[] {
  const out: string[] = [];
  if (!env.RAILWAY_VOLUME_MOUNT_PATH) out.push('no volume is attached: it is what keeps two copies from running');
  if (Number(env.RAILWAY_DEPLOYMENT_DRAINING_SECONDS ?? 0) < MIN_DRAINING_SECONDS)
    out.push(`RAILWAY_DEPLOYMENT_DRAINING_SECONDS must be ${MIN_DRAINING_SECONDS}: time to finish a transaction`);
  if (Number(env.RAILWAY_DEPLOYMENT_OVERLAP_SECONDS ?? 0) !== 0)
    out.push('RAILWAY_DEPLOYMENT_OVERLAP_SECONDS must be 0 or not set');
  if (env.DEPLOYER_PRIVATE_KEY || env.TRADER_PRIVATE_KEY)
    out.push('DEPLOYER_PRIVATE_KEY and TRADER_PRIVATE_KEY do not belong here: remove them');
  if (!env.PORT) out.push('PORT is not set');
  const url = statusUrl(env);
  if (!url) out.push('BOT_STATUS_URL in web/lib/bot-status.ts is empty: GitHub runs could not see this bot');
  else if (env.RAILWAY_PUBLIC_DOMAIN && new URL(url).host !== env.RAILWAY_PUBLIC_DOMAIN)
    out.push(`BOT_STATUS_URL is ${url}, but this service's domain is ${env.RAILWAY_PUBLIC_DOMAIN}`);
  return out;
}

/** Is the always-on bot up? `unknown` is not `stopped`: a bot that does not answer may still be trading. */
export async function alwaysOnBot(
  url: string,
  fetchFn: Fetch = fetch,
): Promise<{ state: 'up'; instance: string } | { state: 'stopped' } | { state: 'unknown' }> {
  try {
    const res = await fetchFn(url, { signal: AbortSignal.timeout(15_000) });
    // Railway's own answer when nothing is deployed at the address (seen on 23 Dec 2026 on an unused one).
    if (res.status === 404 && res.headers.has('x-railway-fallback')) return { state: 'stopped' };
    const body: unknown = res.ok ? await res.json() : undefined;
    return isBotReport(body) ? { state: 'up', instance: body.instance } : { state: 'unknown' };
  } catch {
    return { state: 'unknown' };
  }
}

/** Is a GitHub run of the bot in progress? Undefined if GitHub does not say. */
export async function gitHubRunActive(fetchFn: Fetch = fetch): Promise<boolean | undefined> {
  try {
    const res = await fetchFn(RUNS_URL, {
      headers: { accept: 'application/vnd.github+json' },
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) return undefined;
    const { workflow_runs: runs } = (await res.json()) as { workflow_runs: { status: string }[] };
    return runs.some((r) => r.status === 'in_progress');
  } catch {
    return undefined;
  }
}

interface WaitOptions {
  url: string;
  instance: string;
  sleep: (ms: number) => Promise<void>;
  stopping: () => boolean;
  log: (msg: string) => void;
  /** Does the wallet have a transaction that is sent but not yet in a block? */
  inFlight: () => Promise<boolean>;
  fetchFn?: Fetch;
  now?: () => number;
  /** Shorter, for tests. */
  maxMs?: number;
}

/**
 * The always-on bot's half of the check. First its own /status must be what the public address answers; from then on
 * no GitHub run can start trading. Then any run already in progress must end. If GitHub does not answer, waits until
 * a run that had not seen this bot yet must have exited (pass-limit.ts). Last, nothing the wallet sent may be pending.
 */
export async function waitForOtherBots(o: WaitOptions) {
  await waitForOtherRuns(o);
  let said = false;
  while (!o.stopping()) {
    // If the RPC does not answer, that is not a no.
    if (!(await o.inFlight().catch(() => true))) return;
    if (!said) o.log('NOT TRADING YET: waiting until no transaction of this wallet is pending');
    said = true;
    await o.sleep(10_000);
  }
}

async function waitForOtherRuns({
  url,
  instance,
  sleep,
  stopping,
  log,
  fetchFn,
  now = Date.now,
  maxMs = OTHER_BOT_MAX_MS,
}: WaitOptions) {
  let said = '';
  while (!stopping()) {
    const seen = await alwaysOnBot(url, fetchFn);
    if (seen.state === 'up' && seen.instance === instance) break;
    if (!said) log(`waiting for ${url} to show this copy of the bot`);
    said = 'public';
    await sleep(5_000);
  }
  const visibleAt = now();
  while (!stopping()) {
    const active = await gitHubRunActive(fetchFn);
    if (active === false) return;
    const left = visibleAt + maxMs - now();
    if (active === undefined && left <= 0) {
      log('GitHub did not answer, but any run from before this start has exited by now: going on');
      return;
    }
    const latest = new Date(visibleAt + maxMs + 59_999).toISOString().slice(11, 16); // rounded up to the minute
    const why = active
      ? 'NOT TRADING YET: a GitHub Actions run of the bot is in progress. Asking again every minute until it ends.'
      : "NOT TRADING YET: GitHub's API did not say whether a run of the bot is in progress (it can refuse a shared " +
        `address like Railway's). Asking again every minute; without an answer, trading starts by about ${latest} UTC, ` +
        `${Math.round(maxMs / 60_000)} minutes after this check began. This is a safety wait, not a fault: no need to restart.`;
    if (why !== said) log(why);
    said = why;
    await sleep(left > 0 ? Math.min(left, 60_000) : 60_000);
  }
}
