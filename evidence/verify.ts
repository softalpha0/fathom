// Re-checks every recorded testnet transaction against the chain. Needs no key: anyone can run `pnpm verify`.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

import type { Address, Hex } from 'viem';
import { createPublicClient, http } from 'viem';
import { bscTestnet } from 'viem/chains';

// Some public RPCs drop old receipts, so verify uses BNB Chain's own testnet endpoint unless told otherwise.
// eslint-disable-next-line @typescript-eslint/prefer-nullish-coalescing
const url = process.env.VERIFY_RPC_URL || 'https://data-seed-prebsc-1-s1.bnbchain.org:8545';
const publicClient = createPublicClient({ chain: bscTestnet, transport: http(url, { retryCount: 5 }) });

interface Tx {
  label: string;
  hash: Hex;
  gasUsed: string;
  block: string;
}
interface EvidenceFile {
  chainId: number;
  contracts?: Record<string, Address>;
  txs: Tx[];
}

function* files(dir: string): Generator<string> {
  for (const name of readdirSync(dir).sort()) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) yield* files(p);
    else if (p.endsWith('.json')) yield p;
  }
}

if ((await publicClient.getChainId()) !== 97) throw new Error('RPC is not BSC testnet (97)');
let ok = 0;
let bad = 0;
const fail = (msg: string) => {
  bad++;
  console.log(`  FAIL ${msg}`);
};

for (const file of files('evidence/data')) {
  const rec = JSON.parse(readFileSync(file, 'utf8')) as EvidenceFile;
  if (rec.chainId !== 97) continue;
  console.log(file);
  for (const [name, address] of Object.entries(rec.contracts ?? {})) {
    const code = await publicClient.getCode({ address });
    if (!code || code === '0x') fail(`${name} has no code at ${address}`);
    else ok++;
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
