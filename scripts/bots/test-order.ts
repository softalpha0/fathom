// node scripts/bots/test-order.ts: does the always-on bot take the other side of a stranger's order and settle it?
// Bob (TRADER_PRIVATE_KEY, not the bot's wallet and not the deployer's) deposits, places one small buy, then only
// watches: the counter-order and the settlement must both come from the bot. Then Bob decrypts the fill.
import type { Address, Hex } from 'viem';

import { BOT_ADDRESS, BOT_STATUS_URL, isBotReport, isPolling } from '../../web/lib/bot-status.ts';
import { connect, publicClient } from '../lib/chain.ts';
import {
  chainNow,
  decrypt,
  deposit,
  freshBatch,
  ladderOf,
  loadDeployment,
  placeOrder,
  read,
  sleep,
  writeJson,
} from '../demo/lib.ts';

const SIZE = 50_000n; // 0.05 cWBNBMock: less than the bot's 0.1, so it should fill in full

const report: unknown = await (await fetch(BOT_STATUS_URL, { signal: AbortSignal.timeout(20_000) })).json();
if (!isBotReport(report) || !isPolling(report)) throw new Error('the always-on bot is not online');

const { vault, market } = loadDeployment();
const bob = await connect('TRADER_PRIVATE_KEY');
if (bob.account.address.toLowerCase() === BOT_ADDRESS.toLowerCase()) throw new Error('this must not be the bot wallet');

const { basePrice, tickSize, numTicks } = await ladderOf(market, await read<bigint>(market, 'currentBatch'));
// $20 of room in case the ladder moves before the order goes in.
await deposit(bob, 'Bob', vault, 'quote', SIZE * (basePrice + BigInt(numTicks) * tickSize + 20n));

await freshBatch(market, 180n);
const buy = await placeOrder(bob, 'Bob: place buy (size, limit encrypted)', market, true, SIZE, numTicks - 1);
const fromBlock = BigInt(bob.log[bob.log.length - 1].block);
const placedAt = Date.now();
console.log(`order ${buy.id} in batch ${buy.batch}; now only watching`);

const batchInfo = () => read<[boolean, bigint, bigint[], bigint[]]>(market, 'batchInfo', [buy.batch]);
const closesAt = await read<bigint>(market, 'batchClosesAt', [buy.batch]);
let counterSeconds: number | undefined;
let info = await batchInfo();
while (!info[0]) {
  if (counterSeconds === undefined && info[3].length > 0) {
    counterSeconds = Math.round((Date.now() - placedAt) / 1000);
    console.log(`counter-order seen after ${counterSeconds} s`);
  }
  if ((await chainNow()) > closesAt + 300n) throw new Error(`batch ${buy.batch} was not settled within 5 minutes`);
  await sleep(5_000);
  info = await batchInfo();
}

const [, price, buys, sells] = info;
const traders = await Promise.all(
  sells.map(async (id) => (await read<[Address, bigint, boolean, boolean]>(market, 'orderInfo', [id]))[0]),
);
const handles = await read<Hex[]>(market, 'orderHandles', [buy.id]);
const fill = await decrypt(bob, handles[3], market.address);

const events = await publicClient.getContractEvents({
  address: market.address,
  abi: market.abi,
  fromBlock,
  toBlock: 'latest',
});
const txs = [];
for (const e of events) {
  if (e.eventName !== 'OrderPlaced' && e.eventName !== 'BatchSettled') continue;
  const tx = await publicClient.getTransaction({ hash: e.transactionHash });
  if (tx.from.toLowerCase() !== BOT_ADDRESS.toLowerCase()) continue;
  const receipt = await publicClient.getTransactionReceipt({ hash: e.transactionHash });
  txs.push({
    label: e.eventName === 'OrderPlaced' ? 'bot: counter-order' : `bot: settle batch ${buy.batch}`,
    hash: e.transactionHash,
    gasUsed: receipt.gasUsed.toString(),
    block: receipt.blockNumber.toString(),
  });
}
const settledByBot = txs.some((t) => t.label.startsWith('bot: settle'));
const counterByBot = traders.length === 1 && traders[0].toLowerCase() === BOT_ADDRESS.toLowerCase();
const ok = fill === SIZE && settledByBot && counterByBot;
console.log(`batch ${buy.batch} settled at $${price}: ordered ${SIZE}, filled ${fill}`);
console.log(`counter-order by the bot: ${counterByBot}; settled by the bot: ${settledByBot}; ${ok ? 'PASS' : 'FAIL'}`);
writeJson(`evidence/data/testnet/bot-fill-${new Date().toISOString().slice(0, 10)}.json`, {
  chainId: 97,
  market: market.address,
  trader: bob.account.address,
  bot: BOT_ADDRESS,
  botCommit: report.commit,
  batch: buy.batch,
  order: buy.id,
  buys: buys.length,
  sells: sells.length,
  price,
  size: SIZE,
  fill,
  counterSeconds,
  counterByBot,
  settledByBot,
  ok,
  txs: [...bob.log, ...txs],
});
process.exit(ok ? 0 : 1);
