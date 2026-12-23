// What must be true before the bot may send anything: the right wallet, the right host settings, and no other bot.
//
// Railway and GitHub Actions can't share a lock file, so each announces itself before it looks for the other:
//   - the Railway bot's /status is public before it asks GitHub whether a run is in progress;
//   - a GitHub run is listed as in progress before it asks /status.
// Whichever starts second sees the first. A GitHub run also asks again on every poll, and leaves if Railway is up.
import { BOT_ADDRESS, BOT_STATUS_URL, isBotReport } from '../../web/lib/bot-status.ts';

const RUNS_URL = 'https://api.github.com/repos/softalpha0/fathom/actions/workflows/bots.yml/runs?per_page=10';
/** bots.yml ends a run after 70 minutes, so an unseen one is over by now. */
export const GITHUB_RUN_MAX_MS = 75 * 60_000;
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
  fetchFn?: Fetch;
  now?: () => number;
}

/**
 * The always-on bot's half of the check. First its own /status must be what the public address answers; from then on
 * no GitHub run can start trading. Then any run already in progress must end. If GitHub does not answer, waits as long
 * as a run can last.
 */
export async function waitForOtherBots({ url, instance, sleep, stopping, log, fetchFn, now = Date.now }: WaitOptions) {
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
    if (active === undefined && now() - visibleAt > GITHUB_RUN_MAX_MS) {
      log('GitHub never answered, but any run from before this start has ended by now: going on');
      return;
    }
    const latest = new Date(visibleAt + GITHUB_RUN_MAX_MS).toISOString().slice(11, 16);
    const why = active
      ? 'NOT TRADING YET: a GitHub Actions run of the bot is in progress. Asking again every 2 minutes until it ends.'
      : "NOT TRADING YET: GitHub's API did not say whether a run of the bot is in progress (it can refuse a shared " +
        `address like Railway's). Asking again every 2 minutes; without an answer, trading starts by about ${latest} UTC, ` +
        '75 minutes after this check began. This is a safety wait, not a fault: no need to restart.';
    if (why !== said) log(why);
    said = why;
    await sleep(120_000);
  }
}
