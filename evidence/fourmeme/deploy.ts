// Deploys the meme market on BSC testnet, in steps that can be looked at in between:
//   node evidence/fourmeme/deploy.ts estimate   gas and cost of each deployment, nothing sent
//   node evidence/fourmeme/deploy.ts deploy     wrapper, price feed, vault, market; fills the vault's lists
//   node evidence/fourmeme/deploy.ts check      every address, setting, list and the code on chain; read-only
//   node evidence/fourmeme/deploy.ts finalize   runs the same checks, then vault.finalize(): it cannot be undone
// The deployer key comes from .env and is never printed. Records evidence/data/fourmeme/deployment.json.
import { existsSync, readFileSync } from 'node:fs';

import { encodeDeployData, formatEther, type Address, type Hex } from 'viem';

import { artifact, connect, CUSDC_MOCK, publicClient } from '../../scripts/lib/chain.ts';
import { writeJson } from '../../scripts/demo/lib.ts';
import { deploymentChecks, RATE, type Launch, type MemeDeployment } from './checks.ts';

export const FILE = 'evidence/data/fourmeme/deployment.json';
const LIVE_VAULT = '0x6e98f2d4d1861a31745a02e47fcd0a5f2f4d21d9';
const launch = JSON.parse(readFileSync('evidence/data/fourmeme/launch.json', 'utf8')) as Launch;
const step = process.argv[2];
const load = () => JSON.parse(readFileSync(FILE, 'utf8')) as MemeDeployment;
const SOURCES = {
  MemeWrapper: 'meme/MemeWrapper.sol',
  MemePriceFeed: 'meme/MemePriceFeed.sol',
  FathomVault: 'FathomVault.sol',
  FathomMemeMarket: 'meme/FathomMemeMarket.sol',
} as const;

/** The code on chain is this repo's build; immutable values, which the checks read by name, are blanked out. */
async function codeMatches(name: keyof typeof SOURCES, address: Address) {
  const built = artifact(name, SOURCES[name]) as unknown as {
    deployedBytecode: Hex;
    immutableReferences?: Record<string, { start: number; length: number }[]>;
  };
  const blank = (code: Hex) => {
    let hex = code.slice(2).toLowerCase();
    for (const { start, length } of Object.values(built.immutableReferences ?? {}).flat())
      hex = hex.slice(0, start * 2) + '0'.repeat(length * 2) + hex.slice((start + length) * 2);
    return hex;
  };
  const code = await publicClient.getCode({ address });
  return !!code && blank(code) === blank(built.deployedBytecode);
}

async function check(d: MemeDeployment) {
  const checks = await deploymentChecks(publicClient, d, launch);
  for (const name of Object.keys(SOURCES) as (keyof typeof SOURCES)[])
    checks.push([`${name}: the code on chain is this repo's build`, await codeMatches(name, d.contracts[name])]);
  const live = await publicClient.getCode({ address: LIVE_VAULT });
  const ours = await publicClient.getCode({ address: d.contracts.FathomVault });
  // Without the compiler's metadata at the end (its length is in the last two bytes): it holds a hash of the source
  // text, and commit 11191a8 edited a comment in FathomVault.sol after the live vault was deployed.
  const executable = (code?: Hex) => code?.slice(0, -2 * (parseInt(code.slice(-4), 16) + 2));
  checks.push([
    "the vault's executable code equals the live BNB vault's",
    !!ours && executable(live) === executable(ours),
  ]);
  for (const [what, ok] of checks) console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`);
  const failed = checks.filter(([, ok]) => !ok).length;
  console.log(`${checks.length - failed} of ${checks.length} checks passed`);
  return failed === 0;
}

if (step === 'estimate') {
  const alice = await connect();
  const from = alice.account.address;
  const price = await publicClient.getGasPrice();
  const l = launch.contracts;
  // The feed and the market read contracts that do not exist yet: their gas is only known once those are deployed.
  for (const [name, args] of [
    ['MemeWrapper', [l.FTMEME, RATE, 'Confidential Fathom Test Meme', 'cFTMEME']],
    ['FathomVault', [from]],
  ] as const) {
    const { abi, bytecode } = artifact(name, SOURCES[name]);
    const gas = await publicClient.estimateGas({ account: from, data: encodeDeployData({ abi, bytecode, args }) });
    console.log(`${name}: ${gas} gas, ${formatEther(gas * price)} tBNB`);
  }
} else if (step === 'deploy') {
  if (existsSync(FILE)) throw new Error(`${FILE} exists: already deployed`);
  const alice = await connect();
  const l = launch.contracts;
  const wrapper = await alice.deploy('MemeWrapper', SOURCES.MemeWrapper, [
    l.FTMEME,
    RATE,
    'Confidential Fathom Test Meme',
    'cFTMEME',
  ]);
  const feed = await alice.deploy('MemePriceFeed', SOURCES.MemePriceFeed, [
    wrapper.address,
    l.PancakeV2Pair,
    l.ChainlinkBnbUsd,
  ]);
  const vault = await alice.deploy('FathomVault', SOURCES.FathomVault, [alice.account.address]);
  const market = await alice.deploy('FathomMemeMarket', SOURCES.FathomMemeMarket, [
    vault.address,
    wrapper.address,
    CUSDC_MOCK,
    feed.address,
    l.OpenFourCore,
  ]);
  const record = () => {
    writeJson(FILE, {
      chainId: 97,
      label: "FTMEME was launched with OpenFour's official developer toolkit, on our own testnet fork. No value.",
      script: 'evidence/fourmeme/deploy.ts',
      deployedAt: new Date().toISOString(),
      deployer: alice.account.address,
      finalized: false,
      contracts: {
        MemeWrapper: wrapper.address,
        MemePriceFeed: feed.address,
        FathomVault: vault.address,
        FathomMemeMarket: market.address,
      },
      txs: alice.log,
    });
  };
  record();
  await alice.send(vault.address, vault.abi, 'addToken', [wrapper.address], 'vault.addToken(cFTMEME)');
  await alice.send(vault.address, vault.abi, 'addToken', [CUSDC_MOCK], 'vault.addToken(cUSDCMock)');
  await alice.send(vault.address, vault.abi, 'setMarket', [market.address, true], 'vault.setMarket(meme market)');
  record();
} else if (step === 'check') {
  process.exit((await check(load())) ? 0 : 1);
} else if (step === 'finalize') {
  const d = load();
  if (d.finalized) throw new Error('already finalized');
  if (!(await check(d))) throw new Error('a check failed: not finalized');
  const alice = await connect();
  const { abi } = artifact('FathomVault', SOURCES.FathomVault);
  await alice.send(d.contracts.FathomVault, abi, 'finalize', [], 'vault.finalize() (lists frozen, owner renounced)');
  writeJson(FILE, { ...d, finalized: true, txs: [...d.txs, ...alice.log] });
} else throw new Error('estimate, deploy, check or finalize');
process.exit(0);
