// The meme service on the live market, for a few minutes, from one of our test wallets (not the service's own).
//   node evidence/fourmeme/service-test.ts <toolkit .env>
// Bob is the visitor: he sells in one batch and buys in a later one. The service must answer each with the other side
// and settle both, and call update() when it is due. Records evidence/data/fourmeme/service-test.json.
// Wallets: the service runs from helper 4 (scripts/demo/lib.ts); the holder sends it FTMEME to sell; the deployer
// sends it tBNB if it has too little. The keys come from .env and the toolkit's .env, and are never printed.
import { readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';

import { createPublicClient, encodePacked, type Hex, http, keccak256, parseEther } from 'viem';

import { lifecycle } from '../../scripts/bots/lifecycle.ts';
import { chainNow, encryptOrder, freshBatch, read, sendOrder, sleep, writeJson } from '../../scripts/demo/lib.ts';
import { artifact, connect, connectKey, envKey } from '../../scripts/lib/chain.ts';
import { connectService } from '../../services/meme/chain.ts';
import { CONTRACTS, POLL_MS, RATE } from '../../services/meme/config.ts';
import { createService } from '../../services/meme/service.ts';
import { newLive } from '../../services/meme/status.ts';

const envFile = process.argv[2];
if (!envFile) throw new Error("Pass the path of the toolkit's .env.");
const FUNDED_UNITS = 1_500n; // 300,000,000 FTMEME
const MAX_MS = 70 * 60_000;
/**
 * What earlier tries on 24 Dec 2026 sent; it belongs to this record. Three ended before any order. The fourth settled
 * and answered two batches, then failed here, while writing its record: a public RPC had dropped older receipts.
 */
const EARLIER: [string, Hex][] = [
  [
    "deployer: 0.012 tBNB to the service's test wallet",
    '0x1a16091ceb55076a3af9dc27b493b99fe243e74b9445ad27dc84a343c53eb14a',
  ],
  [
    "holder: 300,000,000 FTMEME to the service's test wallet",
    '0x738132c4880332fecd413543454bb9b7e7e24d2b404f47ac3668b175684529db',
  ],
  ['service: update()', '0x9204777b76506ac1e2ed99d77fbd87d0b44d25c31f262fb3e6cb233adc808b07'],
  ['service: approve the base wrapper', '0xf7a25d9681dcff9818b2d9aca1fba5e0fe801a95b171126e5a435241742e1947'],
  ['service: wrap base', '0x8fac20bd556c3e01817fbe08e8ecfc22d53aed0c5238df31548811f08e1cb176'],
  ['service: setOperator(vault)', '0x62e868cc2b6b44c37507a04f88b9baf215eabdba0fdb9233c8881e5875be4b3f'],
  ['service: deposit base', '0x23f60d7cba5c1b8233678603f8f19493817d26f059f9916c7c6143cf36f9a656'],
  ['service: mint USDCMock (open faucet)', '0x502efd796309c8a923ed82c2568914e3501fdd66a67fce1a23ef00e78652060f'],
  ['service: approve the quote wrapper', '0x442c15e147192744aad542b96673ab6e41015abce82155ce7f3e2f167486270b'],
  ['service: wrap quote', '0x242b0af80941d6a15688ea368a2e255020aac41de2a7941f69b735be27284828'],
  ['service: setOperator(vault)', '0xe95a8783c58c85617d4f09c5179a76bfb2d3fc1ff366e7b818cfe6a343c750d0'],
  ['service: deposit quote', '0x4f121398537b8e34a465da86678273c2230599a0304bdc685779516c6e610fe0'],
  ['service: update()', '0x7487c6bd2dda3cb68e984c58d6cebb2ee0f2a60a06a1389d48886f61e2d4b4a3'],
  ['Bob: sell, as a visitor', '0x05209a17d3fba83a66eff4b95fdaa17cedc5d7336d8487a40750ccb49216eeaa'],
  ['service: buy order', '0xf080b02567fd99df80c14bfb3da5051e0073778975e019decfa7b4a27a5e32ba'],
  ['service: settle batch 57', '0x3a51c11d4189c2b168900725c5d0385323ae06515a019cee76ed90c003818505'],
  ['Bob: buy, as a visitor', '0x4c6696b6b67bbceddcff07d648c2811bb0a003c4921c5a5b75997bad466483a0'],
  ['service: sell order', '0xa15ed7e7cbe624e5ba44f8e072ebdbdf595cf93aaa72724bcb53c2c8897271de'],
  ['service: update()', '0x83d3e6e6e05ead33b68c15cf81f1b6bad993d92b21e7c68b92835e862f9fedcf'],
  ['service: settle batch 58', '0x5dea9499391af4a033be605ccf1e94292ae4477f4926c1b4d6132f01745d316b'],
];
const market = {
  address: CONTRACTS.FathomMemeMarket,
  abi: artifact('FathomMemeMarket', 'meme/FathomMemeMarket.sol').abi,
};
const ftmeme = { address: CONTRACTS.FTMEME, abi: artifact('MockERC20', 'mocks/MockERC20.sol').abi };

const life = lifecycle();
const key = keccak256(encodePacked(['bytes32', 'string'], [envKey('DEPLOYER_PRIVATE_KEY'), 'fathom-helper-4']));
const service = await connectService(key, life);
const holderKey = (parseEnv(readFileSync(envFile, 'utf8')).BUYER_PRIVATE_KEY ?? '').trim().replace(/^0x/i, '');
if (!/^[0-9a-fA-F]{64}$/.test(holderKey)) throw new Error('BUYER_PRIVATE_KEY is missing or malformed');
const holder = await connectKey(`0x${holderKey}`);
const bob = await connect('TRADER_PRIVATE_KEY');
const deployer = await connect('DEPLOYER_PRIVATE_KEY');

const funded = async () => {
  const handles = await Promise.all([service.chain.balanceHandle('base'), service.chain.balanceHandle('quote')]);
  return handles.every((h) => BigInt(h) !== 0n);
};
if (!(await funded())) {
  const hash = await deployer.walletClient.sendTransaction({ to: service.me, value: parseEther('0.012') });
  await deployer.confirm("deployer: 0.012 tBNB to the service's test wallet", hash);
  await holder.send(
    ftmeme.address,
    ftmeme.abi,
    'transfer',
    [service.me, FUNDED_UNITS * RATE],
    "holder: 300,000,000 FTMEME to the service's test wallet",
  );
}

const live = newLive(service.me, 'service-test');
const bot = createService({
  ...service,
  live,
  log: (m) => {
    console.log(`${new Date().toISOString()} service: ${m}`);
  },
  stopping: life.stopping,
});
const started = Date.now();
let rounds = 0;
let goodRounds = 0;
const loop = (async () => {
  while (!life.stopping()) {
    rounds++;
    if (await bot.pass()) goodRounds++;
    void bot.background();
    await life.sleep(POLL_MS);
  }
})();

interface Batch {
  settled: boolean;
  price: bigint;
  buys: bigint[];
  sells: bigint[];
}
const batchInfo = async (b: bigint): Promise<Batch> => {
  const [settled, price, buys, sells] = await read<[boolean, bigint, bigint[], bigint[]]>(market, 'batchInfo', [b]);
  return { settled, price, buys, sells };
};
const inTime = () => Date.now() - started < MAX_MS;

const visits: { visitor: 'sells' | 'buys'; batch: bigint; order: bigint; answer: bigint | null; settled: boolean }[] =
  [];
// The service must have deposited both tokens first: its orders would otherwise shrink to 0.
while (!(await funded()) && inTime()) await sleep(3_000);
if (!(await funded())) throw new Error('the service did not deposit in time');

// After a gap in update() the feed gives no price until the service has kept it going for 30 minutes.
const feed = { address: CONTRACTS.MemePriceFeed, abi: artifact('MemePriceFeed', 'meme/MemePriceFeed.sol').abi };
const hasPrice = () =>
  read(feed, 'latestRoundData').then(
    () => true,
    () => false,
  );
const hadPrice = await hasPrice();
console.log(hadPrice ? 'the feed has a price' : 'the feed has no price: waiting for the service to bring it back');
while (!(await hasPrice()) && inTime()) await sleep(15_000);

for (const isBuy of [false, true]) {
  const order = await encryptOrder(bob, market, 400n, isBuy ? 255 : 0);
  await freshBatch(market, 120n);
  const placed = await sendOrder(bob, `Bob: ${isBuy ? 'buy' : 'sell'}, as a visitor`, market, isBuy, order);
  let b = await batchInfo(placed.batch);
  while (!b.settled && inTime()) {
    await sleep(5_000);
    b = await batchInfo(placed.batch);
  }
  const answers = isBuy ? b.sells : b.buys;
  visits.push({
    visitor: isBuy ? 'buys' : 'sells',
    batch: placed.batch,
    order: placed.id,
    answer: answers[0] ?? null,
    settled: b.settled,
  });
  console.log(
    `batch ${placed.batch}: Bob ${isBuy ? 'buys' : 'sells'}, answered ${answers.length > 0}, settled ${b.settled}`,
  );
}
while (!live.lastUpdate && inTime()) await sleep(5_000);

life.stop('test over');
await loop;
await service.idle();
// BNB Chain's own RPC: publicnode had no receipt for a transaction 6 hours old.
const older = createPublicClient({ transport: http('https://data-seed-prebsc-1-s1.bnbchain.org:8545') });
const earlier = await Promise.all(
  EARLIER.map(async ([label, hash]) => {
    const r = await older.getTransactionReceipt({ hash });
    return { label, hash, gasUsed: r.gasUsed.toString(), block: r.blockNumber.toString() };
  }),
);
const byBlock = (a: { block: string }, b: { block: string }) => Number(BigInt(a.block) - BigInt(b.block));
writeJson('evidence/data/fourmeme/service-test.json', {
  chainId: 97,
  script: 'evidence/fourmeme/service-test.ts',
  finishedAt: new Date(Number(await chainNow()) * 1000).toISOString(),
  note: "Run from one of our test wallets, not the service's own. Fill amounts are not decrypted here.",
  service: service.me,
  visitor: bob.account.address,
  minutes: Math.round((Date.now() - started) / 60_000),
  rounds,
  goodRounds,
  decryption: live.decryption,
  priceAtStart: hadPrice,
  visits,
  txs: [...earlier, ...service.log, ...holder.log, ...bob.log, ...deployer.log].sort(byBlock),
} satisfies Record<string, unknown> & { service: Hex });
const ok = visits.length === 2 && visits.every((v) => v.answer !== null && v.settled) && live.lastUpdate !== null;
console.log(ok ? 'PASS: both visits answered and settled, update() called' : 'FAIL');
process.exit(ok ? 0 : 1);
