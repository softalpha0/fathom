// Records the launch of our test token: launched with OpenFour's official developer toolkit, on our own testnet fork.
// Reads only the toolkit's result files and public RPC data. No key.
//   node evidence/fourmeme/record-launch.ts <openfour-docs>/developer/fork-deploy/out
// Writes evidence/data/fourmeme/launch.json, whose transactions and addresses `pnpm verify` rechecks.
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { createPublicClient, formatEther, getAddress, http, parseAbi, type Address, type Hex } from 'viem';
import { bscTestnet } from 'viem/chains';

const dir = process.argv[2];
if (!dir) throw new Error("Pass the toolkit's out folder.");
const json = (name: string) => JSON.parse(readFileSync(join(dir, name), 'utf8')) as unknown;
const fork = json('fork-deployment.json') as { addresses: Record<string, Address> };
const { results } = json('create-test-preset-result.json') as {
  results: { preset: string; presetId: string; token: Address; vault: Address; createTx: Hex; raiseAmount: string }[];
};
const [made] = results;
const launchFile = readdirSync(dir)
  .filter((n) => n.startsWith('launch-'))
  .sort()
  .at(-1);
if (!launchFile) throw new Error('no launch-*.json');
const launch = json(launchFile) as { buyer: Address; creatorBuyTx: Hex; fundTx: Hex; sellOutTx: Hex };

// The two wallets' wrap and approve transactions, printed by buy-ftmeme.js.
const labelled: [string, Hex][] = [
  ...[...readFileSync(join(dir, 'fork.log'), 'utf8').matchAll(/tx=(0x[0-9a-f]{64})/g)].map((m, i): [string, Hex] => [
    `toolkit: deploy our OpenFour fork, transaction ${i + 1}`,
    m[1] as Hex,
  ]),
  ['create FTMEME (creator)', made.createTx],
  ['creator: wrap tBNB', '0x3693f05a4d4db937e9f03fc79239dbaba039376778a92a358b3010f073905a72'],
  ['creator: approve', '0x4f65b1300bb064e8b452abd926a70aabbe917cda4ee1067a128701fd634f3fa4'],
  ['creator buys 10% of the sale', launch.creatorBuyTx],
  ['creator funds the second test wallet', launch.fundTx],
  ['second wallet: wrap tBNB', '0x1f21197ef7dc66b741fb96a3895fd3517264ddd5ce91a45e6fcf66a3bea20fc1'],
  ['second wallet: approve', '0xb61df252c51a445c1b3486dca6ecbb0e487bc81d8b3e91c389756a2256264dec'],
  ['second wallet buys the other 90%: sold out, graduated to PancakeSwap V2', launch.sellOutTx],
];

const FACTORY = '0x6725F303b657a9451d8BA641348b6761A6CC7a17';
const BNB_USD = '0x2514895c72f50D8bd4B4F9b1110F0D6bD2c97526';
const wbnb = fork.addresses.wbnb;
const client = createPublicClient({
  chain: bscTestnet,
  transport: http(process.env.VERIFY_RPC_URL ?? 'https://bsc-testnet-rpc.publicnode.com', { retryCount: 5 }),
});
const abi = parseAbi([
  'function getPair(address, address) view returns (address)',
  'function getReserves() view returns (uint112, uint112, uint32)',
  'function token0() view returns (address)',
  'function balanceOf(address) view returns (uint256)',
  'function totalSupply() view returns (uint256)',
  'function name() view returns (string)',
  'function symbol() view returns (string)',
  'function phase() view returns (uint8)',
  'function migratedPools(address) view returns (bool)',
  'function latestRoundData() view returns (uint80, int256, uint256, uint256, uint80)',
]);

const txs = [];
let fees = 0n;
let first: Address | undefined;
for (const [label, hash] of labelled) {
  const r = await client.getTransactionReceipt({ hash });
  if (r.status !== 'success') throw new Error(`${label} did not succeed`);
  if (label.startsWith('create FTMEME')) first = r.from;
  fees += r.gasUsed * r.effectiveGasPrice;
  txs.push({ label, hash, gasUsed: r.gasUsed.toString(), block: r.blockNumber.toString() });
}
if (!first) throw new Error('no creator');
const creator = getAddress(first);
const { token, vault } = made;
const pair = await client.readContract({ address: FACTORY, abi, functionName: 'getPair', args: [token, wbnb] });
const at = await client.getBlock();
const opts = { abi, blockNumber: at.number } as const;
const [r0, r1] = await client.readContract({ ...opts, address: pair, functionName: 'getReserves' });
const token0 = await client.readContract({ ...opts, address: pair, functionName: 'token0' });
const tokenFirst = token0.toLowerCase() === token.toLowerCase();
const [, bnbUsd] = await client.readContract({ ...opts, address: BNB_USD, functionName: 'latestRoundData' });
const graduated = await client.getBlock({ blockNumber: BigInt(txs[txs.length - 1].block) });
const held = async (who: Address) =>
  formatEther(await client.readContract({ ...opts, address: token, functionName: 'balanceOf', args: [who] }));

const out = {
  chainId: 97,
  label: "Launched with OpenFour's official developer toolkit, on our own testnet fork. Test token, no value.",
  notListed: 'This is not a token on four.meme.',
  toolkit: 'github.com/four-meme-community/openfour-docs, commit 079a45e, developer/fork-deploy',
  scripts: [
    "deploy the fork: the toolkit's own scripts, unchanged, with its source list cut to the bondingV1 preset",
    "create the token: the toolkit's create-test-preset.js with the name and symbol changed, preset bondingV1 only",
    'buy and graduate: evidence/fourmeme/buy-ftmeme.js (ours)',
  ],
  script: 'evidence/fourmeme/record-launch.ts',
  token: {
    name: await client.readContract({ ...opts, address: token, functionName: 'name' }),
    symbol: await client.readContract({ ...opts, address: token, functionName: 'symbol' }),
    supply: formatEther(await client.readContract({ ...opts, address: token, functionName: 'totalSupply' })),
    preset: made.preset,
    presetId: made.presetId,
    raiseTbnb: made.raiseAmount,
    creator,
    secondWallet: launch.buyer,
    graduatedAt: new Date(Number(graduated.timestamp) * 1000).toISOString(),
    phase: await client.readContract({ ...opts, address: vault, functionName: 'phase' }),
    pairIsMigratedPool: await client.readContract({
      ...opts,
      address: token,
      functionName: 'migratedPools',
      args: [pair],
    }),
  },
  contracts: {
    FTMEME: token,
    OpenFourVault: vault,
    PancakeV2Pair: pair,
    PancakeV2Factory: FACTORY,
    ChainlinkBnbUsd: BNB_USD,
    OpenFourCore: fork.addresses.core,
    OpenFourRegistry: fork.addresses.registry,
    OpenFourFeeRouter: fork.addresses.feeRouter,
    OpenFourCreateDeployer: fork.addresses.createDeployer,
    OpenFourTools: fork.addresses.tools,
  },
  pool: {
    block: at.number.toString(),
    time: new Date(Number(at.timestamp) * 1000).toISOString(),
    tokenReserve: formatEther(tokenFirst ? r0 : r1),
    wbnbReserve: formatEther(tokenFirst ? r1 : r0),
    bnbUsd: (Number(bnbUsd) / 1e8).toString(),
  },
  holdings: { creator: await held(creator), secondWallet: await held(launch.buyer) },
  feesTbnb: formatEther(fees),
  txs,
};
mkdirSync('evidence/data/fourmeme', { recursive: true });
writeFileSync('evidence/data/fourmeme/launch.json', JSON.stringify(out, null, 2) + '\n');
console.log(`wrote launch.json: ${txs.length} transactions, all successful, ${formatEther(fees)} tBNB in fees`);
