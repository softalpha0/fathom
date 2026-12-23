// Is the demo bot online? It runs as a GitHub Actions job (.github/workflows/bots.yml), so GitHub's public API knows:
// it is online while the job's bot step is running. That takes two requests, no key; GitHub allows 60 an hour per
// visitor's address, and the page asks every 5 minutes. Its gas is read from the chain.
import type { Address } from 'viem';

import { publicClient, REPO_URL } from './config';

/** The bot's own wallet: an ordinary address, public like any trader's. */
export const BOT_ADDRESS: Address = '0xc70480a285035C5B630561e2945b8F57749c80aC';
const API = REPO_URL.replace('https://github.com/', 'https://api.github.com/repos/');
const BOT_STEP = 'Run the bot'; // the step's name in bots.yml starts with this
const MIN_TBNB = 10_000_000_000_000_000n; // 0.01 tBNB: MIN_TBNB in scripts/bots/run.ts

export type BotState =
  | { state: 'online'; since: string }
  | { state: 'starting' }
  | { state: 'out-of-gas' }
  | { state: 'offline'; lastSeen?: string }
  /** GitHub did not answer (or this address used up its requests): not the same as offline. */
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

export async function readBot(): Promise<BotState> {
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
