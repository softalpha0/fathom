// node scripts/bots/measure.ts [minutes]: memory, processor time and cost of the always-on bot, from its public
// /status. Waits for the bot to be online, then samples it every 30 s (60 minutes by default). No key.
import { BOT_STATUS_URL, type BotReport, isBotReport, isPolling } from '../../web/lib/bot-status.ts';
import { writeJson } from '../demo/lib.ts';

const MINUTES = Number(process.argv[2] ?? 60);
const EVERY_MS = 30_000;
// Hobby usage rates, https://docs.railway.com/pricing/plans (checked 2026-12-23). Network traffic is not measured.
const USD_PER_GB_MONTH = 10;
const USD_PER_VCPU_MONTH = 20;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function ask(): Promise<BotReport | undefined> {
  try {
    const res = await fetch(BOT_STATUS_URL, { signal: AbortSignal.timeout(15_000) });
    const body: unknown = res.ok ? await res.json() : undefined;
    return isBotReport(body) ? body : undefined;
  } catch {
    return undefined;
  }
}

let first = await ask();
let said = '';
while (!first || !isPolling(first)) {
  const state = first?.state ?? 'no answer';
  if (state !== said) console.log(`${new Date().toISOString()} bot: ${state}; waiting for it to be online`);
  said = state;
  await sleep(EVERY_MS);
  first = await ask();
}
console.log(`${new Date().toISOString()} online: measuring for ${MINUTES} min`);

const samples: BotReport[] = [first];
let missed = 0;
let notPolling = 0;
const end = Date.now() + MINUTES * 60_000;
while (Date.now() < end) {
  await sleep(EVERY_MS);
  const r = await ask();
  if (!r) {
    missed++;
    continue;
  }
  if (!isPolling(r)) notPolling++;
  samples.push(r);
}

const last = samples[samples.length - 1];
const restarts = new Set(samples.map((s) => s.instance)).size - 1;
if (restarts > 0) throw new Error(`the bot restarted ${restarts} times: processor time cannot be compared. Run again.`);
const seconds = (Date.parse(last.now) - Date.parse(first.now)) / 1000;
const rss = samples.map((s) => s.usage.rssMb);
const averageMb = rss.reduce((a, b) => a + b, 0) / rss.length;
const vcpu = (last.usage.cpuSeconds - first.usage.cpuSeconds) / seconds;
const round = (x: number, digits = 2) => Number(x.toFixed(digits));
writeJson(`evidence/data/bot/railway-${first.now.slice(0, 10)}.json`, {
  source: BOT_STATUS_URL,
  commit: first.commit,
  instance: first.instance,
  from: first.now,
  to: last.now,
  minutes: round(seconds / 60, 1),
  samples: samples.length,
  missed,
  notPolling,
  memoryMb: { average: round(averageMb, 0), max: Math.max(...rss), peakSinceStart: last.usage.peakRssMb },
  averageVcpu: round(vcpu, 4),
  usdPerMonth: {
    memory: round((averageMb / 1000) * USD_PER_GB_MONTH),
    processor: round(vcpu * USD_PER_VCPU_MONTH),
    total: round((averageMb / 1000) * USD_PER_GB_MONTH + vcpu * USD_PER_VCPU_MONTH),
    note: `At $${USD_PER_GB_MONTH} per GB and $${USD_PER_VCPU_MONTH} per vCPU a month. Network and volume are not included.`,
  },
});
process.exit(0);
