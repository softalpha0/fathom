import { network } from 'hardhat';

import type { Ladder } from '../reference/matcher.ts';
import { freshBlock } from './clock.ts';

// K = 10 ticks, $2 apart. Each batch centres its ladder on the feed: at $438 the nearest tick lands on index 5,
// so the batch's ladder is $428..$446.
export const TICK_SIZE = 2n;
export const NUM_TICKS = 10;
export const LADDER: Ladder = { basePrice: 428n, tickSize: TICK_SIZE, numTicks: NUM_TICKS };
export const FEED_PRICE = 438n; // whole dollars
export const FEED_ANSWER = FEED_PRICE * 10n ** 8n; // the mock feed reports 8 decimals, like Chainlink
export const PRICE_TICK = 5;
export const BATCH_SECONDS = 300n;
export const MAX_PRICE_AGE = 7200n;

type Conn = Awaited<ReturnType<typeof network.create>>;
export type Wallet = Awaited<ReturnType<Conn['viem']['getWalletClients']>>[number];
type Hex = `0x${string}`;

const OPERATOR_UNTIL = 2 ** 48 - 1; // uint48 max: the vault stays an operator

/**
 * Deploys tokens, vault, mock feed and market on a fresh local chain with the FHE mock. The vault is finalised
 * (lists frozen, ownership renounced) unless `finalize` is false, so every test runs against the live setup.
 */
export async function deployFathom({ finalize = true } = {}) {
  const conn = await network.create();
  const { viem, fhevm } = conn;
  const wallets = await viem.getWalletClients();
  const [owner] = wallets;
  const testClient = await viem.getTestClient();
  const publicClient = await viem.getPublicClient();

  const baseErc20 = await viem.deployContract('MockERC20', ['Base (Mock)', 'BASE', 6]);
  const quoteErc20 = await viem.deployContract('MockERC20', ['Quote (Mock)', 'QUOTE', 6]);
  const base = await viem.deployContract('MockConfidentialWrapper', [baseErc20.address, 'Confidential Base', 'cBASE']);
  const quote = await viem.deployContract('MockConfidentialWrapper', [
    quoteErc20.address,
    'Confidential Quote',
    'cQUOTE',
  ]);
  const vault = await viem.deployContract('FathomVault', [owner.account.address]);
  const feed = await viem.deployContract('MockPriceFeed', [FEED_ANSWER]);
  const market = await viem.deployContract('FathomMarket', [
    vault.address,
    base.address,
    quote.address,
    feed.address,
    TICK_SIZE,
    NUM_TICKS,
  ]);
  await vault.write.addToken([base.address]);
  await vault.write.addToken([quote.address]);
  await vault.write.setMarket([market.address, true]);
  if (finalize) await vault.write.finalize();

  const tokens = { base: { erc20: baseErc20, wrapper: base }, quote: { erc20: quoteErc20, wrapper: quote } };

  async function encrypt64(contractAddress: Hex, user: Wallet, value: bigint) {
    const { encryptedValues, inputProof } = await fhevm.client.encryptValues({
      values: [{ type: 'euint64', value }],
      contractAddress,
      userAddress: user.account.address,
    });
    return { handle: encryptedValues[0], inputProof };
  }

  /**
   * Wraps `amount` fresh test tokens, makes the vault an operator, then asks the vault to pull `request`
   * (default: the same amount). The vault credits only what the token actually moved.
   */
  async function deposit(user: Wallet, asset: 'base' | 'quote', amount: bigint, request = amount) {
    const { erc20, wrapper } = tokens[asset];
    const as = { account: user.account };
    if (amount > 0n) {
      await erc20.write.mint([user.account.address, amount], as);
      await erc20.write.approve([wrapper.address, amount], as);
      await wrapper.write.wrap([user.account.address, amount], as);
    }
    await wrapper.write.setOperator([vault.address, OPERATOR_UNTIL], as);
    const { handle, inputProof } = await encrypt64(vault.address, user, request);
    return vault.write.deposit([wrapper.address, handle, inputProof], as);
  }

  /**
   * The chain clock follows the wall clock, so on a slow machine a window can end between a test's first order and
   * its settle. Start an empty batch near its end afresh: the orders of one test then share one batch.
   */
  async function fullWindow() {
    const batch = await market.read.currentBatch();
    const [, , buys, sells] = await market.read.batchInfo([batch]);
    const closesAt = await market.read.batchClosesAt([batch]);
    const left = closesAt - (await publicClient.getBlock()).timestamp;
    if (buys.length + sells.length === 0 && left < BATCH_SECONDS - 60n) await closeBatch();
  }

  async function place(user: Wallet, isBuy: boolean, size: bigint, tick: number) {
    const { encryptedValues, inputProof } = await fhevm.client.encryptValues({
      values: [
        { type: 'euint64', value: size },
        { type: 'euint8', value: BigInt(tick) },
      ],
      contractAddress: market.address,
      userAddress: user.account.address,
    });
    await fullWindow();
    const id = await market.read.orderCount();
    const hash = await market.write.placeOrder([isBuy, encryptedValues[0], encryptedValues[1], inputProof], {
      account: user.account,
    });
    return { id, hash };
  }

  async function withdraw(user: Wallet, asset: 'base' | 'quote', amount: bigint) {
    const { handle, inputProof } = await encrypt64(vault.address, user, amount);
    return vault.write.withdraw([tokens[asset].wrapper.address, handle, inputProof], { account: user.account });
  }

  /**
   * Moves the chain to the exact start of the next batch and returns the batch that just closed.
   * The next batch then has its full length ahead of it, however slow the test machine is.
   */
  async function closeBatch() {
    const batch = await market.read.currentBatch();
    const closesAt = await market.read.batchClosesAt([batch]);
    const now = (await publicClient.getBlock()).timestamp;
    if (closesAt > now) await testClient.setNextBlockTimestamp({ timestamp: closesAt });
    await testClient.mine({ blocks: 1 });
    // Keep the feed fresh relative to the new block time.
    await feed.write.set([FEED_ANSWER]);
    return batch;
  }

  const decrypt64 = async (euint64: Hex, contractAddress: Hex, user: Wallet) => {
    await freshBlock(conn);
    return fhevm.helpers.decryptUint64({ euint64, contractAddress, userAddress: user.account.address });
  };

  const decrypt8 = async (euint8: Hex, contractAddress: Hex, user: Wallet) => {
    await freshBlock(conn);
    return fhevm.helpers.decryptUint8({ euint8, contractAddress, userAddress: user.account.address });
  };

  const balanceOf = async (user: Wallet, asset: 'base' | 'quote') => {
    const handle = await vault.read.balanceOf([user.account.address, tokens[asset].wrapper.address]);
    return decrypt64(handle, vault.address, user);
  };

  /** The trader's confidential token balance outside the vault. */
  const tokenBalance = async (user: Wallet, asset: 'base' | 'quote') => {
    const { wrapper } = tokens[asset];
    const handle = await wrapper.read.confidentialBalanceOf([user.account.address]);
    return decrypt64(handle, wrapper.address, user);
  };

  const fillOf = async (orderId: bigint, user: Wallet) => {
    const [, , , fill] = await market.read.orderHandles([orderId]);
    return decrypt64(fill, market.address, user);
  };

  return {
    conn,
    fhevm,
    viem,
    wallets,
    publicClient,
    testClient,
    vault,
    market,
    feed,
    tokens,
    encrypt64,
    deposit,
    place,
    withdraw,
    closeBatch,
    decrypt64,
    decrypt8,
    balanceOf,
    tokenBalance,
    fillOf,
  };
}
