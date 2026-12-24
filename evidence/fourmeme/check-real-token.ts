// Deploys the price adapter and FathomMemeMarket against the real test token, its real pool, the real PancakeSwap
// factory, our real OpenFour fork and the real Chainlink feed, on a LOCAL copy of BSC testnet. Nothing is sent to
// testnet and no key is needed: anvil's public development account pays.
//   anvil --fork-url https://bsc-testnet-rpc.publicnode.com --chain-id 97 --port 8597
//   node evidence/fourmeme/check-real-token.ts
// Orders are not placed here: a local copy has no Zama coprocessor. The FHE mock covers them (test/meme).
import { readFileSync, writeFileSync } from 'node:fs';

import {
  BaseError,
  createPublicClient,
  createTestClient,
  createWalletClient,
  decodeErrorResult,
  encodeDeployData,
  getAddress,
  http,
  parseAbi,
  type Abi,
  type Address,
  type Hex,
} from 'viem';
import { bscTestnet } from 'viem/chains';

const transport = http('http://127.0.0.1:8597', { timeout: 60_000 });
const chain = bscTestnet;
const publicClient = createPublicClient({ chain, transport });
const wallet = createWalletClient({ chain, transport });
const testClient = createTestClient({ chain, transport, mode: 'anvil' });
// Refuses to run against anything but a local anvil.
const client = await publicClient.request({ method: 'web3_clientVersion' });
if (!client.startsWith('anvil')) throw new Error(`not a local anvil: ${client}`);
const [account] = await wallet.getAddresses();

const { contracts, token, pool } = JSON.parse(readFileSync('evidence/data/fourmeme/launch.json', 'utf8')) as {
  contracts: Record<string, Address>;
  token: { creator: Address };
  pool: { tokenReserve: string; wbnbReserve: string };
};
const RATE = 200_000n * 10n ** 18n;
const WBNB = '0xae13d989daC2f0dEbFf460aC112a837C89BAa7cd';
const CUSDC_MOCK = '0xbD875FBC6048461f703691793049Da082CeF9e78'; // Zama's list, see CLAUDE.md and docs/JUDGES.md

const artifact = (path: string) =>
  JSON.parse(readFileSync(`artifacts/contracts/${path}.json`, 'utf8')) as { abi: Abi; bytecode: Hex };
async function deploy(path: string, args: unknown[]): Promise<Address> {
  const { abi, bytecode } = artifact(path);
  const hash = await wallet.deployContract({ account, abi, bytecode, args });
  const { contractAddress, status } = await publicClient.waitForTransactionReceipt({ hash });
  if (status !== 'success' || !contractAddress) throw new Error(`${path} was not deployed`);
  return contractAddress;
}
/** The constructor's custom error, from a simulated deployment. */
async function refusal(path: string, args: unknown[]): Promise<string> {
  const { abi, bytecode } = artifact(path);
  try {
    await publicClient.call({ account, data: encodeDeployData({ abi, bytecode, args }) });
  } catch (e) {
    const cause = e instanceof BaseError ? e.walk((x) => typeof (x as { data?: unknown }).data === 'string') : null;
    const data = (cause as { data?: Hex } | null)?.data;
    if (data) return decodeErrorResult({ abi, data }).errorName;
    throw e;
  }
  return 'accepted';
}

const checks: { check: string; result: string; ok: boolean }[] = [];
const expect = (check: string, result: string, ok: boolean) => {
  checks.push({ check, result, ok });
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${check}: ${result}`);
};

const wrapper = await deploy('meme/MemeWrapper.sol/MemeWrapper', [contracts.FTMEME, RATE, 'cFTMEME', 'cFTMEME']);
const feed = await deploy('meme/MemePriceFeed.sol/MemePriceFeed', [
  wrapper,
  contracts.PancakeV2Pair,
  contracts.ChainlinkBnbUsd,
]);
const vault = await deploy('FathomVault.sol/FathomVault', [account]);
const MARKET = 'meme/FathomMemeMarket.sol/FathomMemeMarket';
const market = await deploy(MARKET, [vault, wrapper, CUSDC_MOCK, feed, contracts.OpenFourCore]);
const marketAbi = artifact(MARKET).abi;
const creator = (await publicClient.readContract({
  address: market,
  abi: marketAbi,
  functionName: 'creator',
})) as Address;
expect('creator read from the real OpenFour fork', creator, creator === getAddress(token.creator));

// A token the core has never heard of.
const other = await deploy('mocks/MockERC20.sol/MockERC20', ['Not OpenFour', 'NOPE', 18]);
const otherWrapper = await deploy('meme/MemeWrapper.sol/MemeWrapper', [other, RATE, 'cNOPE', 'cNOPE']);
const r1 = await refusal(MARKET, [vault, otherWrapper, CUSDC_MOCK, feed, contracts.OpenFourCore]);
expect("a token OpenFour's core does not know", r1, r1 === 'NotOpenFourToken');
// Our own pair of FTMEME and WBNB, not made by PancakeSwap's factory.
const fake = await deploy('mocks/MockPancake.sol/MockPancakePair', [contracts.FTMEME, WBNB]);
await publicClient.waitForTransactionReceipt({
  hash: await wallet.writeContract({
    account,
    address: fake,
    abi: parseAbi(['function trade(uint112, uint112)']),
    functionName: 'trade',
    args: [1_000n, 1_000n],
  }),
});
const fakeFeed = await deploy('meme/MemePriceFeed.sol/MemePriceFeed', [wrapper, fake, contracts.ChainlinkBnbUsd]);
const r2 = await refusal(MARKET, [vault, wrapper, CUSDC_MOCK, fakeFeed, contracts.OpenFourCore]);
expect('a pool that is not the PancakeSwap V2 pair', r2, r2 === 'WrongPool');

const feedAbi = artifact('meme/MemePriceFeed.sol/MemePriceFeed').abi;
const read = () =>
  publicClient.readContract({ address: feed, abi: feedAbi, functionName: 'latestRoundData' }) as Promise<
    readonly [bigint, bigint, bigint, bigint, bigint]
  >;
const early = await read().then(
  () => 'a price',
  (e: unknown) => (String(e).includes('NotEnoughHistory') ? 'NotEnoughHistory' : String(e)),
);
expect('price right after deployment', early, early === 'NotEnoughHistory');
await testClient.increaseTime({ seconds: 31 * 60 });
await testClient.mine({ blocks: 1 });
const [, answer] = await read();
const [, bnb] = await publicClient.readContract({
  address: contracts.ChainlinkBnbUsd,
  abi: parseAbi(['function latestRoundData() view returns (uint80, int256, uint256, uint256, uint80)']),
  functionName: 'latestRoundData',
});
const spot = (Number(pool.wbnbReserve) / Number(pool.tokenReserve)) * 200_000 * 1e6 * (Number(bnb) / 1e8);
const got = Number(answer) / 1e8;
expect(
  'price after 31 minutes with no trade, dollars per 1,000,000 units (pool price now in brackets)',
  `${got.toFixed(2)} (${spot.toFixed(2)})`,
  Math.abs(got / spot - 1) < 1e-6,
);
const [base, tick, ticks] = (await publicClient.readContract({
  address: market,
  abi: marketAbi,
  functionName: 'batchLadder',
  args: [await publicClient.readContract({ address: market, abi: marketAbi, functionName: 'currentBatch' })],
})) as [bigint, bigint, number];
expect('the ladder the next order would open', `${base} + ${ticks} ticks of ${tick}`, tick > 0n && ticks === 41);

const block = await publicClient.getBlock();
writeFileSync(
  'evidence/data/fourmeme/local-copy-check.json',
  JSON.stringify(
    {
      script: 'evidence/fourmeme/check-real-token.ts',
      kind: 'local copy of BSC testnet (anvil fork): the real token, pool, factory, OpenFour fork and Chainlink feed; nothing was sent to testnet',
      forkedNear: block.number.toString(),
      date: new Date().toISOString().slice(0, 10),
      checks,
    },
    null,
    2,
  ) + '\n',
);
const failed = checks.filter((c) => !c.ok).length;
console.log(`${checks.length - failed} of ${checks.length} checks passed`);
process.exit(failed ? 1 : 0);
