// Is the demo bot online? The always-on bot says so itself, at /status. Until BOT_STATUS_URL is set, the bot runs as a
// GitHub Actions job (.github/workflows/bots.yml) and GitHub's public API knows: it is online while the job's bot step
// is running. That takes two requests, no key; GitHub allows 60 an hour per visitor's address, so the page asks every
// 5 minutes. Its gas is then read from the chain.
import { BOT_ADDRESS, BOT_STATUS_URL, isBotReport, isPolling } from './bot-status';
import { publicClient, REPO_URL } from './config';

export const POLL_MS = BOT_STATUS_URL ? 30_000 : 5 * 60_000;
const API = REPO_URL.replace('https://github.com/', 'https://api.github.com/repos/');
const BOT_STEP = 'Run the bot'; // the step's name in bots.yml starts with this
const MIN_TBNB = 10_000_000_000_000_000n; // 0.01 tBNB: MIN_TBNB in scripts/bots/run.ts

export type BotState =
  | { state: 'online'; since: string }
  | { state: 'starting' }
  | { state: 'out-of-gas' }
  | { state: 'offline'; lastSeen?: string }
  /** No clear answer: not the same as offline. */
  | { state: 'unknown' };

async function api<T>(path: string): Promise<T> {
  const res = await fetch(`${API}${path}`, {
    headers: { accept: 'application/vnd.github+json' },
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`GitHub API answered ${res.status}`);
  return (await res.json()) as T;
}

interface Run {
  id: number;
  status: string;
  conclusion: string | null;
  updated_at: string;
}
interface Job {
  steps?: { name: string; status: string; started_at: string | null }[];
}

async function readAlwaysOn(): Promise<BotState> {
  try {
    const res = await fetch(BOT_STATUS_URL, { signal: AbortSignal.timeout(15_000), cache: 'no-store' });
    const r: unknown = res.ok ? await res.json() : undefined;
    if (!isBotReport(r)) return { state: 'unknown' };
    if (r.state === 'waiting' || r.state === 'starting') return { state: 'starting' };
    if (!isPolling(r)) return { state: 'offline', lastSeen: r.lastPollAt ?? undefined };
    return r.hasGas === false ? { state: 'out-of-gas' } : { state: 'online', since: r.startedAt };
  } catch {
    return { state: 'unknown' };
  }
}

export async function readBot(): Promise<BotState> {
  if (BOT_STATUS_URL) return readAlwaysOn();
  try {
    const { workflow_runs: runs } = await api<{ workflow_runs: Run[] }>('/actions/workflows/bots.yml/runs?per_page=10');
    const running = runs.find((r) => r.status === 'in_progress');
    if (!running) {
      const last = runs.find((r) => r.conclusion === 'success');
      return { state: 'offline', lastSeen: last?.updated_at };
    }
    const { jobs } = await api<{ jobs: Job[] }>(`/actions/runs/${running.id}/jobs`);
    const step = jobs.flatMap((j) => j.steps ?? []).find((s) => s.name.startsWith(BOT_STEP));
    if (step?.status !== 'in_progress') return { state: 'starting' };
    if ((await publicClient.getBalance({ address: BOT_ADDRESS })) < MIN_TBNB) return { state: 'out-of-gas' };
    return { state: 'online', since: step.started_at ?? running.updated_at };
  } catch {
    return { state: 'unknown' };
  }
}
