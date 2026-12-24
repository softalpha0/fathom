// pnpm health: pre-demo check. One line per check, green or red; exits 1 on any red.
// Reads BSC testnet and the bot's /status (GitHub's public API while the bot runs there). BOT_PRIVATE_KEY (in .env) is used only to decrypt the bot's own
// vault balance; without it that line is red.
import { execSync } from 'node:child_process';

import type { Address, Hex } from 'viem';
import { formatEther, parseEther, zeroAddress } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';

import { BOT_STATUS_URL, isBotReport, isPolling } from '../web/lib/bot-status.ts';
import { connectKey, envKey, publicClient } from './lib/chain.ts';
import { decrypt, loadDeployment, read, TOKENS } from './demo/lib.ts';

const MIN_TBNB = parseEther('0.02');
const MIN_VAULT = { base: 1_000_000n, quote: 1_000_000_000n }; // what the bot tops up below
const BOT_RUN_MAX_AGE_MIN = 75; // a run of the bots workflow lasts 55 min
const SETTLE_GRACE = 180n; // seconds after a batch closes before an unsettled batch counts as red
const BOTS_WORKFLOW = 'bots.yml';

const { vault, market } = loadDeployment();
let red = 0;
const line = (ok: boolean, text: string) => {
  if (!ok) red++;
  console.log(`${ok ? '\x1b[32mGREEN\x1b[0m' : '\x1b[31mRED  \x1b[0m'} ${text}`);
};
const guard = async (what: string, f: () => Promise<void>) => {
  try {
    await f();
  } catch (e) {
    line(false, `${what}: ${(e as Error).message.split('\n')[0]}`);
  }
};

const now = (await publicClient.getBlock()).timestamp;

await guard('contracts', async () => {
  for (const [name, address] of [
    ['vault', vault.address],
    ['market', market.address],
  ] as const) {
    const code = await publicClient.getCode({ address });
    line(!!code && code !== '0x', `${name} ${address} has code`);
  }
});

await guard('vault', async () => {
  const finalized = await read<boolean>(vault, 'finalized');
  const owner = await read<Address>(vault, 'owner');
  line(finalized && owner === zeroAddress, `vault finalised (finalized() ${finalized}, owner ${owner})`);
});

await guard('feed and ladder', async () => {
  const feed = await read<Address>(market, 'feed');
  const maxAge = await read<bigint>(market, 'MAX_PRICE_AGE');
  const [, answer, , updatedAt] = await publicClient.readContract({
    address: feed,
    abi: [
      {
        name: 'latestRoundData',
        type: 'function',
        stateMutability: 'view',
        inputs: [],
        outputs: [{ type: 'uint80' }, { type: 'int256' }, { type: 'uint256' }, { type: 'uint256' }, { type: 'uint80' }],
      },
    ] as const,
    functionName: 'latestRoundData',
  });
  const age = now - updatedAt;
  line(
    age <= maxAge,
    `feed fresh: BNB $${(Number(answer) / 1e8).toFixed(2)}, updated ${age} s ago (limit ${maxAge} s)`,
  );
  const batch = await read<bigint>(market, 'currentBatch');
  const [basePrice, tickSize, numTicks] = await read<[bigint, bigint, number]>(market, 'batchLadder', [batch]);
  const top = basePrice + BigInt(numTicks - 1) * tickSize;
  const inside = answer >= basePrice * 10n ** 8n && answer <= top * 10n ** 8n;
  line(inside, `price inside batch ${batch}'s ladder: $${basePrice} to $${top}`);
});

await guard('bot wallet', async () => {
  const key = process.env.BOT_PRIVATE_KEY ? envKey('BOT_PRIVATE_KEY') : undefined;
  const address = (process.env.BOT_ADDRESS ?? (key ? privateKeyToAccount(key).address : undefined)) as
    Address | undefined;
  if (!address) {
    line(false, 'bot wallet: set BOT_PRIVATE_KEY (or BOT_ADDRESS for the tBNB line only) in .env');
    return;
  }
  const tbnb = await publicClient.getBalance({ address });
  line(tbnb >= MIN_TBNB, `bot ${address}: ${formatEther(tbnb)} tBNB (needs ${formatEther(MIN_TBNB)})`);
  if (!key) {
    line(false, 'bot vault balance: needs BOT_PRIVATE_KEY to decrypt it');
    return;
  }
  const bot = await connectKey(key, { allowEmpty: true });
  for (const asset of ['base', 'quote'] as const) {
    const h = await read<Hex>(vault, 'balanceOf', [address, TOKENS[asset].wrapper]);
    const balance = BigInt(h) === 0n ? 0n : await decrypt(bot, h, vault.address);
    line(
      balance >= MIN_VAULT[asset],
      `bot vault ${TOKENS[asset].name}: ${Number(balance) / 1e6} (tops up below ${Number(MIN_VAULT[asset]) / 1e6})`,
    );
  }
});

await guard('bot', async () => {
  if (BOT_STATUS_URL) {
    const res = await fetch(BOT_STATUS_URL, { signal: AbortSignal.timeout(20_000) });
    const r: unknown = res.ok ? await res.json() : undefined;
    if (!isBotReport(r)) {
      line(false, `always-on bot: ${BOT_STATUS_URL} answered ${res.status}`);
      return;
    }
    line(isPolling(r), `always-on bot: ${r.state}, last poll ${r.lastPollAt ?? 'none yet'}, up since ${r.startedAt}`);
    console.log(`     its own balance last read: ${r.balanceReadAt ?? 'not since it started'}`);
    return;
  }
  const repo =
    process.env.GITHUB_REPOSITORY ??
    /github\.com[:/](.+?)(\.git)?$/.exec(execSync('git remote get-url origin').toString().trim())?.[1];
  const res = await fetch(`https://api.github.com/repos/${repo}/actions/workflows/${BOTS_WORKFLOW}/runs?per_page=5`, {
    headers: { accept: 'application/vnd.github+json' },
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) {
    line(false, `last bot run: GitHub API answered ${res.status} for ${repo}/${BOTS_WORKFLOW}`);
    return;
  }
  const { workflow_runs: runs } = (await res.json()) as {
    workflow_runs: { status: string; conclusion: string | null; created_at: string; html_url: string }[];
  };
  const last = runs.find((r) => r.status === 'in_progress' || r.conclusion === 'success');
  const ageMin = last ? (Date.now() - Date.parse(last.created_at)) / 60_000 : Infinity;
  line(
    ageMin <= BOT_RUN_MAX_AGE_MIN,
    last
      ? `last bot run started ${ageMin.toFixed(0)} min ago (${last.status === 'in_progress' ? 'running' : 'succeeded'}): ${last.html_url}`
      : `no running or successful ${BOTS_WORKFLOW} run found`,
  );
});

await guard('settlement', async () => {
  const current = await read<bigint>(market, 'currentBatch');
  const seconds = await read<bigint>(market, 'BATCH_SECONDS');
  const first = current > 288n ? current - 288n : 0n; // the last 24 hours of 5-minute batches
  const ids = [];
  for (let b = first; b < current; b++) ids.push(b);
  const infos = await publicClient.multicall({
    contracts: ids.map((b) => ({
      address: market.address,
      abi: market.abi,
      functionName: 'batchInfo',
      args: [b],
    })),
    allowFailure: false,
  });
  let withOrders = 0;
  const late: bigint[] = [];
  for (const [i, info] of (infos as [boolean, bigint, bigint[], bigint[]][]).entries()) {
    const [settled, , buys, sells] = info;
    if (buys.length + sells.length === 0) continue;
    withOrders++;
    const closesAt = await read<bigint>(market, 'batchClosesAt', [ids[i]]);
    if (!settled && now - closesAt > SETTLE_GRACE) late.push(ids[i]);
  }
  line(
    late.length === 0,
    `last 24 h (batches ${first} to ${current - 1n}, ${seconds} s each): ${withOrders - late.length} of ${withOrders} batches with orders settled` +
      (late.length ? `; not settled: ${late.join(', ')}` : ''),
  );
});

console.log(red === 0 ? '\nhealth: all green' : `\nhealth: ${red} red`);
process.exit(red === 0 ? 0 : 1);
