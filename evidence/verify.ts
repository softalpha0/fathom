// Re-checks every recorded testnet transaction against the chain. Needs no key: anyone can run `pnpm verify`.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

import type { Address, Hex } from 'viem';
import { createPublicClient, http, zeroAddress } from 'viem';
import { bscTestnet } from 'viem/chains';

interface Tx {
  label: string;
  hash: Hex;
  gasUsed: string;
  block: string;
}
interface EvidenceFile {
  chainId: number;
  contracts?: Record<string, Address>;
  finalized?: boolean;
  txs: Tx[];
}

function* files(dir: string): Generator<string> {
  for (const name of readdirSync(dir).sort()) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) yield* files(p);
    else if (p.endsWith('.json')) yield p;
  }
}

const records = [...files('evidence/data')]
  .map((file) => ({ file, rec: JSON.parse(readFileSync(file, 'utf8')) as EvidenceFile }))
  .filter(({ rec }) => rec.chainId === 97);

// Public BSC testnet RPCs, tried in order. One is used only if eth_chainId answers 0x61 (97) and it still serves
// the oldest recorded receipt: some public RPCs drop old receipts, and then every old transaction would fail.
// Some networks cannot reach one or another of them. VERIFY_RPC_URL replaces the list.
const RPCS = [
  'https://bsc-testnet-rpc.publicnode.com',
  'https://data-seed-prebsc-1-s1.bnbchain.org:8545',
  'https://bsc-testnet.public.blastapi.io',
];
const oldest = records
  .flatMap(({ rec }) => rec.txs)
  .filter((t) => t.block)
  .sort((a, b) => Number(BigInt(a.block) - BigInt(b.block)))[0] as Tx | undefined;

async function rpc(url: string, method: string, params: unknown[]): Promise<unknown> {
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      signal: AbortSignal.timeout(15_000),
    });
    return ((await res.json()) as { result?: unknown }).result;
  } catch {
    return undefined;
  }
}

const candidates = process.env.VERIFY_RPC_URL ? [process.env.VERIFY_RPC_URL] : RPCS;
let url: string | undefined;
for (const c of candidates) {
  const id = await rpc(c, 'eth_chainId', []);
  if (id !== '0x61') {
    console.log(`RPC ${c}: ${id ? `chain ${JSON.stringify(id)}, not 0x61` : 'unreachable'}, trying the next`);
    continue;
  }
  if (oldest && !(await rpc(c, 'eth_getTransactionReceipt', [oldest.hash]))) {
    console.log(`RPC ${c}: no receipt for the oldest record (block ${oldest.block}), trying the next`);
    continue;
  }
  url = c;
  break;
}
if (!url) {
  console.log('No BSC testnet RPC answered with the full history. Set VERIFY_RPC_URL to one that does.');
  process.exit(1);
}
console.log(`RPC: ${url}${process.env.VERIFY_RPC_URL ? ' (from VERIFY_RPC_URL)' : ''}\n`);
const publicClient = createPublicClient({ chain: bscTestnet, transport: http(url, { retryCount: 5 }) });

const vaultViews = [
  { name: 'finalized', type: 'function', stateMutability: 'view', inputs: [], outputs: [{ type: 'bool' }] },
  { name: 'owner', type: 'function', stateMutability: 'view', inputs: [], outputs: [{ type: 'address' }] },
  {
    name: 'isMarket',
    type: 'function',
    stateMutability: 'view',
    inputs: [{ type: 'address' }],
    outputs: [{ type: 'bool' }],
  },
] as const;

let ok = 0;
let bad = 0;
const fail = (msg: string) => {
  bad++;
  console.log(`  FAIL ${msg}`);
};

for (const { file, rec } of records) {
  console.log(file);
  for (const [name, address] of Object.entries(rec.contracts ?? {})) {
    const code = await publicClient.getCode({ address });
    if (!code || code === '0x') fail(`${name} has no code at ${address}`);
    else ok++;
  }
  // A deployment recorded as finalised: the vault's lists are frozen and nobody owns it.
  const vault = rec.contracts?.FathomVault;
  const market = rec.contracts?.FathomMarket;
  if (rec.finalized && vault && market) {
    const read = { address: vault, abi: vaultViews } as const;
    const checks: [string, boolean][] = [
      ['vault.finalized() is true', await publicClient.readContract({ ...read, functionName: 'finalized' })],
      [
        'vault.owner() is the zero address',
        (await publicClient.readContract({ ...read, functionName: 'owner' })) === zeroAddress,
      ],
      [
        'vault.isMarket(FathomMarket) is true',
        await publicClient.readContract({ ...read, functionName: 'isMarket', args: [market] }),
      ],
    ];
    for (const [what, pass] of checks) {
      if (pass) {
        ok++;
        console.log(`  ok ${what}`);
      } else fail(`${what}: not so on chain`);
    }
  }
  for (const tx of rec.txs) {
    const r = await publicClient.getTransactionReceipt({ hash: tx.hash }).catch(() => undefined);
    if (!r) {
      fail(`${tx.label}: ${tx.hash} not found`);
      continue;
    }
    if (r.status !== 'success') fail(`${tx.label}: status ${r.status}`);
    else if (r.gasUsed.toString() !== tx.gasUsed)
      fail(`${tx.label}: gas ${r.gasUsed} on chain, ${tx.gasUsed} recorded`);
    else if (tx.block && r.blockNumber.toString() !== tx.block)
      fail(`${tx.label}: block ${r.blockNumber}, recorded ${tx.block}`);
    else ok++;
  }
}
console.log(`\n${ok} checks passed, ${bad} failed`);
process.exit(bad === 0 ? 0 : 1);
