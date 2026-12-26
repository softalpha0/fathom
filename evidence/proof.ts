// pnpm proof: writes the README "Measured" table from evidence/data and evidence/fixtures, between
// <!-- proof:start --> and <!-- proof:end -->, and the short list of results near its top, between
// <!-- results:start --> and <!-- results:end -->. pnpm proof --check exits 1 if the README is out of date.
// Every number in both is read from a record here; nothing is typed in by hand.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { format, resolveConfig } from 'prettier';

const README = 'README.md';
const START = '<!-- proof:start -->';
const END = '<!-- proof:end -->';
const RESULTS_START = '<!-- results:start -->';
const RESULTS_END = '<!-- results:end -->';

type Json = Record<string, unknown>;
// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- the caller names the record's shape
const load = <T = Json>(path: string): T => JSON.parse(readFileSync(path, 'utf8')) as T;
const n = (v: unknown) => Number(v).toLocaleString('en-US');
const link = (text: string, path: string) => `[${text}](${path.replace(/\\/g, '/')})`;
const files = (dir: string, re: RegExp) =>
  readdirSync(dir)
    .filter((f) => re.test(f))
    .sort()
    .map((f) => join(dir, f));

interface Tx {
  label: string;
  hash: string;
  gasUsed: string;
}
interface Deployment {
  contracts: { FathomVault: string; FathomMarket: string };
}
interface MeasureRow {
  shape: string;
  settleGas: string;
  settleTx: string;
  matched: boolean;
  fills: unknown[];
}

const deployment = load<Deployment>('evidence/data/deployments/bsctestnet.json');
const market = deployment.contracts.FathomMarket.toLowerCase();
const onLive = (rec: Json) =>
  String((rec.contracts as Json | undefined)?.FathomMarket ?? rec.market).toLowerCase() === market;
const testnet = files('evidence/data/testnet', /\.json$/).map((path) => ({ path, rec: load(path) }));

// Local suites (mock).
const MOCK = 'evidence/data/mock/tests.json';
const mock = load<{
  recordedAt: string;
  commit: string;
  tests: { passing: number; failing: number };
  attacks: { number: number; passing: number; failing: number }[];
  reference100?: { matched: number; batches: number; fills: number };
  hcu: { step: string; hcu: number; depth: number }[];
}>(MOCK);
const attackTests = mock.attacks.reduce((s, a) => s + a.passing, 0);
const attackFails = mock.attacks.reduce((s, a) => s + a.failing, 0);

// Reference matcher on testnet: the live deployment's demo run and measured batches.
const demo = testnet.find(({ path, rec }) => path.includes('demo-run-') && onLive(rec));
const measured = testnet.filter(({ path, rec }) => /settle-gas-\d/.test(path) && onLive(rec));
const tnBatches: { matched: boolean; fills: number }[] = [];
if (demo) {
  const decrypted = demo.rec.decrypted as Json;
  tnBatches.push({
    matched: (demo.rec.checks as Json).matchesReference === true,
    fills: Object.keys(decrypted).length,
  });
}
for (const { rec } of measured)
  for (const r of rec.rows as MeasureRow[]) tnBatches.push({ matched: r.matched, fills: r.fills.length });
const tnMatched = tnBatches.filter((b) => b.matched).length;
const tnFills = tnBatches.reduce((s, b) => s + b.fills, 0);

// Attacks on testnet: the latest run.
const attackRuns = files('evidence/data/testnet', /^attacks-.*\.json$/);
const attackRun = attackRuns.at(-1);
const attacks = attackRun
  ? load<{ held: number; of: number; startedAt: string; txs: unknown[] }>(attackRun)
  : undefined;

// Gas per step: receipts of the live deployment's demo run.
const demoTxs = (demo?.rec.txs ?? []) as Tx[];
const gasOf = (re: RegExp) => demoTxs.find((t) => re.test(t.label));
const steps: [string, Tx | undefined][] = [
  ['deposit', gasOf(/: deposit /)],
  ['placeOrder (buy, first of the batch)', gasOf(/place buy/)],
  ['placeOrder (sell)', gasOf(/place sell/)],
  ['cancelOrder', gasOf(/: cancel /)],
  ['withdraw', gasOf(/: withdraw /)],
];
const settleRows: { orders: string; gas: string; hash: string; source: string }[] = [];
const settle0 = gasOf(/^settle batch/);
if (settle0 && demo) settleRows.push({ orders: '1 + 1', gas: settle0.gasUsed, hash: settle0.hash, source: demo.path });
for (const { path, rec } of measured)
  for (const r of rec.rows as MeasureRow[])
    settleRows.push({ orders: r.shape.replace('+', ' + '), gas: r.settleGas, hash: r.settleTx, source: path });
settleRows.sort((a, b) => Number(a.orders.split(' ')[0]) - Number(b.orders.split(' ')[0]));
const hcuOf = (orders: string) => mock.hcu.find((h) => h.step === `settle ${orders}`);

// Sandwiches: our own scan of BSC mainnet.
const SANDWICHES = 'evidence/fixtures/sandwiches.json';
const sandwiches = load<{
  casesFound: number;
  totalLossUsdInScan: string;
  scanned: { fromBlock: string; toBlock: string; blocks: string; fromTime: string; toTime: string; hours: string };
  zeroLossCasesFound: number;
  defaultList: { casesOffList: number };
}>(SANDWICHES);
const sw = sandwiches;
const utc = (iso: string) => iso.slice(0, 16).replace('T', ' ');
const scanRange = `${Number(sw.scanned.hours)} hours, ${utc(sw.scanned.fromTime)} to ${utc(sw.scanned.toTime)} UTC, blocks ${sw.scanned.fromBlock} to ${sw.scanned.toBlock}`;
const offList = sw.defaultList.casesOffList;

// verify: the last recorded run.
const VERIFY = 'evidence/data/verify-summary.json';
let verify: { passed: number; failed: number; placeOrders: number; at: string } | undefined;
try {
  verify = load(VERIFY);
} catch {
  verify = undefined;
}

const tx = (hash: string) => `[tx](https://testnet.bscscan.com/tx/${hash})`;
const rows: [string, string, string][] = [
  [
    'Tests passing (local, FHE mock)',
    `**${mock.tests.passing}** passing, ${mock.tests.failing} failing`,
    `${link('mock/tests.json', MOCK)}, commit ${mock.commit}`,
  ],
  [
    'Attack tests (local, FHE mock)',
    `**${attackTests}** passing, ${attackFails} failing, over attacks ${mock.attacks.map((a) => a.number).join(', ')}`,
    link('test/attacks/', 'test/attacks'),
  ],
  [
    'Attacks held on BSC testnet',
    attacks ? `**${attacks.held} of ${attacks.of}**, ${attacks.txs.length} transactions` : 'not run yet',
    attackRun ? link(attackRun.split(/[\\/]/).pop() ?? '', attackRun) : '',
  ],
  [
    'Reference matcher, local (FHE mock)',
    mock.reference100
      ? `**${mock.reference100.matched} of ${mock.reference100.batches}** batches matched (${n(mock.reference100.fills)} fills)`
      : 'not recorded',
    link('test/reference/', 'test/reference'),
  ],
  [
    'Reference matcher, BSC testnet',
    `**${tnMatched} of ${tnBatches.length}** batches matched (${tnFills} decrypted values)`,
    [demo?.path, ...measured.map((m) => m.path)]
      .filter((p): p is string => !!p)
      .map((p) => link(p.split(/[\\/]/).pop() ?? '', p))
      .join(', '),
  ],
  ...steps.map(([step, t]): [string, string, string] => [
    `Gas: ${step} (BSC testnet)`,
    t ? n(t.gasUsed) : 'not recorded',
    t ? tx(t.hash) : '',
  ]),
  ...settleRows.map((r): [string, string, string] => {
    const h = hcuOf(r.orders);
    return [
      `Settle a batch of ${r.orders} orders`,
      `${n(r.gas)} gas (BSC testnet)${h ? `; ${n(h.hcu)} HCU, depth ${n(h.depth)} (mock)` : ''}`,
      tx(r.hash),
    ];
  }),
  [
    'Real sandwiches on BSC mainnet, PancakeSwap V2 only (our scan)',
    `**${sw.casesFound}** cases, victims lost **$${sw.totalLossUsdInScan}** in total (${scanRange}); ${offList === sw.casesFound ? 'all ' : `${offList} of `}${sw.casesFound} involved tokens outside PancakeSwap's default list`,
    link('fixtures/sandwiches.json', SANDWICHES),
  ],
  [
    'Zero-loss cases in the same scan, not counted above',
    `${sw.zeroLossCasesFound} cases, each under $0.005`,
    link('fixtures/sandwiches.json', SANDWICHES),
  ],
  [
    '`pnpm verify` (public RPC, no key)',
    verify
      ? `**${verify.passed}** checks passed, ${verify.failed} failed (${verify.placeOrders} placeOrder calldata checks)`
      : 'not recorded',
    verify ? `${link('verify-summary.json', VERIFY)}, ${verify.at.slice(0, 10)}` : '',
  ],
];

const table = [
  START,
  '<!-- Generated by `pnpm proof` from evidence/data and evidence/fixtures. Do not edit by hand. -->',
  '',
  '| Measured | Result | Record |',
  '| --- | --- | --- |',
  ...rows.map((r) => `| ${r.join(' | ')} |`),
  '',
  'Gas is from BSC testnet receipts. HCU is from the local FHE mock: the chain does not report it. The sandwich losses are real BSC mainnet transactions; everything Fathom-side is BSC testnet.',
  END,
].join('\n');

// The strongest results, for a reader with one minute. The table has all of them.
const results = [
  RESULTS_START,
  '<!-- Generated by `pnpm proof`. Do not edit by hand. -->',
  '',
  attacks && attackRun
    ? `- **${attacks.held} of ${attacks.of}** attacks on Fathom held on BSC testnet, in ${attacks.txs.length} transactions ([record](${attackRun.replace(/\\/g, '/')})).`
    : '- Attacks on BSC testnet: not run yet.',
  mock.reference100
    ? `- **${mock.reference100.matched} of ${mock.reference100.batches}** random test batches matched our plain-number reference exactly. This is a local simulation ([record](${MOCK})).`
    : '- Reference batches: not recorded.',
  `- **${tnMatched} of ${tnBatches.length}** batches on BSC testnet matched the same reference: ${tnFills} decrypted values ([records](#measured)).`,
  verify
    ? `- **${n(verify.passed)}** checks passed and ${verify.failed} failed when \`pnpm verify\` last compared our records with the chain, on ${verify.at.slice(0, 10)} ([record](${VERIFY})).`
    : '- `pnpm verify`: not recorded.',
  `- **${sw.casesFound}** real sandwich attacks found on BNB Chain mainnet in ${Number(sw.scanned.hours)} hours, which cost those traders **$${sw.totalLossUsdInScan}** ([record](${SANDWICHES})). PancakeSwap V2 only, ${utc(sw.scanned.fromTime)} to ${utc(sw.scanned.toTime)} UTC, blocks ${sw.scanned.fromBlock} to ${sw.scanned.toBlock}.`,
  RESULTS_END,
].join('\n');

const readme = readFileSync(README, 'utf8');
const put = (text: string, start: string, end: string, block: string) => {
  const a = text.indexOf(start);
  const b = text.indexOf(end);
  if (a < 0 || b < a) {
    console.log(`README has no ${start} ... ${end} block.`);
    process.exit(1);
  }
  return text.slice(0, a) + block + text.slice(b + end.length);
};
// Formatted with the repo's Prettier settings, so `pnpm format:check` and `pnpm proof --check` agree.
const next = await format(put(put(readme, START, END, table), RESULTS_START, RESULTS_END, results), {
  ...(await resolveConfig(README)),
  filepath: README,
});
if (process.argv.includes('--check')) {
  if (next !== readme) {
    console.log('The README results are out of date: run pnpm proof.');
    process.exit(1);
  }
  console.log('The README results and "Measured" table are in sync with evidence/data.');
} else {
  writeFileSync(README, next);
  console.log(`wrote the results and the Measured table (${rows.length} rows) into ${README}`);
}
