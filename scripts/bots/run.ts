// pnpm bots: the demo bot. An ordinary trader with no special rights: it uses the same public functions as any
// visitor, from its own wallet, with its own vault balance.
//
//   - Settles every closed batch that has orders, as soon as it closes. Anyone may do this; the bot just does it
//     promptly, because a batch can only settle while the feed is still inside that batch's ladder.
//   - When someone else has an order in the current batch, places one small order on the other side, so a visitor's
//     order has something to match against. Never more than one order per side per batch (the contract refuses a
//     second one too). Its sizes are encrypted like everyone else's.
//   - Keeps its own vault balance topped up from the open-mint test tokens.
//
// Modes:  pnpm bots              loop for BOT_MINUTES (default 55), polling every 10 s
//         pnpm bots --once       one pass, for a scheduler
//
// Key: BOT_PRIVATE_KEY (a testnet-only wallet with a little tBNB). Never printed. For a local trial only,
// BOT_KEY_FROM_DEPLOYER=1 derives one from DEPLOYER_PRIVATE_KEY in memory (as the attack runner's helpers do).
import type { Address, Hex } from 'viem';
import { encodePacked, keccak256, parseEther } from 'viem';

import { connect, connectKey, envKey, publicClient } from '../lib/chain.ts';
import {
  chainNow,
  decrypt,
  deposit,
  encryptOrder,
  loadDeployment,
  read,
  sendOrder,
  sleep,
  TOKENS,
  type Party,
} from '../demo/lib.ts';

const once = process.argv.includes('--once');
const MINUTES = Number(process.env.BOT_MINUTES ?? 55);
const POLL_MS = 10_000;
const LOOKBACK = BigInt(process.env.BOT_LOOKBACK ?? 24); // closed batches checked for settlement: 2 hours
const SIZE = 100_000n; // 0.1 cWBNBMock per counter-order
const BUY_TICK = 255; // a buy above the top tick is always eligible
const SELL_TICK = 0; // a sell at tick 0 is always eligible
const MIN_LEFT = 45n; // seconds left in a batch to still place a counter-order
const LOW = { base: 1_000_000n, quote: 1_000_000_000n }; // top up below 1 cWBNBMock / 1,000 cUSDCMock
const TOP_UP = { base: 3_000_000n, quote: 3_000_000_000n };
const MIN_TBNB = parseEther('0.01');

const log = (msg: string) => {
  console.log(`${new Date().toISOString()} ${msg}`);
};

function botKey(): Hex {
  if (process.env.BOT_PRIVATE_KEY) return envKey('BOT_PRIVATE_KEY');
  if (process.env.BOT_KEY_FROM_DEPLOYER === '1')
    return keccak256(encodePacked(['bytes32', 'string'], [envKey('DEPLOYER_PRIVATE_KEY'), 'fathom-bot-0']));
  throw new Error('BOT_PRIVATE_KEY is not set (see .env.example).');
}

const { vault, market } = loadDeployment();
const bot: Party = await connectKey(botKey(), { allowEmpty: true });
// Local trial only: the deployer wallet funds the derived bot wallet with a little tBNB for gas.
if (
  process.env.BOT_KEY_FROM_DEPLOYER === '1' &&
  (await publicClient.getBalance({ address: bot.account.address })) < MIN_TBNB
) {
  const alice = await connect('DEPLOYER_PRIVATE_KEY');
  const hash = await alice.walletClient.sendTransaction({ to: bot.account.address, value: parseEther('0.03') });
  await alice.confirm('deployer: send the local bot 0.03 tBNB for gas', hash);
}
const me = bot.account.address;
log(`bot ${me} on market ${market.address}, ${once ? 'one pass' : `${MINUTES} min`}`);

/** `send` simulates first, so a refusal (for example PriceOutsideLadder) costs no gas: log it and go on. */
async function trySend(fn: string, args: readonly unknown[], label: string) {
  try {
    await bot.send(market.address, market.abi, fn, args, label);
    return true;
  } catch (e) {
    log(`skip ${label}: ${(e as { shortMessage?: string }).shortMessage ?? (e as Error).message.split('\n')[0]}`);
    return false;
  }
}

async function settleClosed() {
  const current = await read<bigint>(market, 'currentBatch');
  for (let b = current - 1n; b >= 0n && b >= current - LOOKBACK; b--) {
    const [settled, , buys, sells] = await read<[boolean, bigint, bigint[], bigint[]]>(market, 'batchInfo', [b]);
    if (settled || buys.length + sells.length === 0) continue;
    if (await trySend('settle', [b], `settle batch ${b} (${buys.length} buys, ${sells.length} sells)`))
      log(`settled batch ${b}`);
  }
}

// Orders are encrypted ahead of time: encryption takes longer than a batch's last minute.
const ready: { buy?: Awaited<ReturnType<typeof encryptOrder>>; sell?: Awaited<ReturnType<typeof encryptOrder>> } = {};
async function prepare() {
  ready.buy ??= await encryptOrder(bot, market, SIZE, BUY_TICK);
  ready.sell ??= await encryptOrder(bot, market, SIZE, SELL_TICK);
}

async function counterOrders() {
  const batch = await read<bigint>(market, 'currentBatch');
  const left = (await read<bigint>(market, 'batchClosesAt', [batch])) - (await chainNow());
  const [, , buys, sells] = await read<[boolean, bigint, bigint[], bigint[]]>(market, 'batchInfo', [batch]);
  const others = async (ids: bigint[]) => {
    let n = 0;
    for (const id of ids) {
      const [trader] = await read<[Address, bigint, boolean, boolean]>(market, 'orderInfo', [id]);
      if (trader.toLowerCase() !== me.toLowerCase()) n++;
    }
    return n;
  };
  // Someone else buys: the bot sells, and the other way round.
  for (const [theirs, isBuy] of [
    [buys, false],
    [sells, true],
  ] as const) {
    if ((await others(theirs)) === 0) continue;
    if (await read<boolean>(market, 'hasOrdered', [batch, me, isBuy])) continue;
    if (left < MIN_LEFT) {
      log(`batch ${batch}: ${left} s left, too late for a counter-order`);
      continue;
    }
    await prepare();
    const order = isBuy ? ready.buy : ready.sell;
    if (!order) continue;
    try {
      const placed = await sendOrder(
        bot,
        `counter-order: ${isBuy ? 'buy' : 'sell'} in batch ${batch}`,
        market,
        isBuy,
        order,
      );
      log(`batch ${placed.batch}: ${isBuy ? 'buy' : 'sell'} order ${placed.id} placed`);
    } catch (e) {
      log(`counter-order refused: ${(e as Error).message.split('\n')[0]}`);
    }
    if (isBuy) ready.buy = undefined;
    else ready.sell = undefined;
  }
}

async function topUp() {
  const tbnb = await publicClient.getBalance({ address: me });
  if (tbnb < MIN_TBNB) log(`LOW tBNB: ${Number(tbnb) / 1e18} (needs at least ${Number(MIN_TBNB) / 1e18})`);
  for (const asset of ['base', 'quote'] as const) {
    const h = await read<Hex>(vault, 'balanceOf', [me, TOKENS[asset].wrapper]);
    const balance = BigInt(h) === 0n ? 0n : await decrypt(bot, h, vault.address);
    if (balance >= LOW[asset]) continue;
    log(`${TOKENS[asset].name} vault balance ${balance} is low: depositing ${TOP_UP[asset]}`);
    await deposit(bot, 'bot', vault, asset, TOP_UP[asset]);
  }
}

async function pass() {
  await settleClosed();
  await counterOrders();
}

await topUp();
if (once) {
  await pass();
} else {
  const end = Date.now() + MINUTES * 60_000;
  let lastTopUp = Date.now();
  while (Date.now() < end) {
    try {
      await pass();
      if (Date.now() - lastTopUp > 15 * 60_000) {
        await topUp();
        lastTopUp = Date.now();
      }
      await prepare();
    } catch (e) {
      // One failed read or send must not end the run: log it and try again on the next poll.
      log(`error: ${(e as Error).message.split('\n')[0]}`);
    }
    await sleep(POLL_MS);
  }
}
log('done');
process.exit(0);
