import { network } from 'hardhat';

import type { MarketParams } from '../reference/matcher.ts';

export const PARAMS: MarketParams = { ladderFloor: 400n, tickSize: 1n, minSize: 1_000n };
export const BATCH_SECONDS = 60n;
export const MAX_PRICE_AGE = 3600n;
export const FEED_PRICE = 438n; // whole dollars; the mock feed reports it with 8 decimals
export const PRICE_TICK = Number(FEED_PRICE - PARAMS.ladderFloor); // 38

type Conn = Awaited<ReturnType<typeof network.create>>;
export type Wallet = Awaited<ReturnType<Conn['viem']['getWalletClients']>>[number];
type Hex = `0x${string}`;

/** Deploys tokens, vault, mock feed and market on a fresh local chain with the FHE mock. */
export async function deployFathom() {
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
  const feed = await viem.deployContract('MockPriceFeed', [FEED_PRICE * 10n ** 8n]);
  const market = await viem.deployContract('FathomMarket', [
    vault.address,
    base.address,
    quote.address,
    feed.address,
    PARAMS.ladderFloor,
    PARAMS.tickSize,
    PARAMS.minSize,
    BATCH_SECONDS,
    MAX_PRICE_AGE,
  ]);
  await vault.write.addToken([base.address]);
  await vault.write.addToken([quote.address]);
  await vault.write.setMarket([market.address, true]);

  const tokens = { base: { erc20: baseErc20, wrapper: base }, quote: { erc20: quoteErc20, wrapper: quote } };

  async function encrypt64(contractAddress: Hex, user: Wallet, value: bigint) {
    const { encryptedValues, inputProof } = await fhevm.client.encryptValues({
      values: [{ type: 'euint64', value }],
      contractAddress,
      userAddress: user.account.address,
    });
    return { handle: encryptedValues[0], inputProof };
  }

  /** Wraps fresh test tokens and deposits them into the vault with one confidential transfer. */
  async function deposit(user: Wallet, asset: 'base' | 'quote', amount: bigint) {
    const { erc20, wrapper } = tokens[asset];
    const as = { account: user.account };
    await erc20.write.mint([user.account.address, amount], as);
    await erc20.write.approve([wrapper.address, amount], as);
    await wrapper.write.wrap([user.account.address, amount], as);
    const { handle, inputProof } = await encrypt64(wrapper.address, user, amount);
    return wrapper.write.confidentialTransferAndCall([vault.address, handle, inputProof, '0x'], as);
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
    await feed.write.set([FEED_PRICE * 10n ** 8n]);
    return batch;
  }

  // The mock rejects a decryption whose signed start time is more than 3 s ahead of the latest block, and
  // the local chain only makes blocks on demand. Under load (all test files at once) signing alone can take
  // longer than that, so keep the chain clock up to 15 s ahead of the wall clock before each decryption.
  const CLOCK_LEAD = 15n;
  async function freshBlock() {
    const target = BigInt(Math.floor(Date.now() / 1000)) + CLOCK_LEAD;
    const latest = (await publicClient.getBlock()).timestamp;
    if (latest < target) await testClient.setNextBlockTimestamp({ timestamp: target });
    await testClient.mine({ blocks: 1 });
  }

  const decrypt64 = async (euint64: Hex, contractAddress: Hex, user: Wallet) => {
    await freshBlock();
    return fhevm.helpers.decryptUint64({ euint64, contractAddress, userAddress: user.account.address });
  };

  const decrypt8 = async (euint8: Hex, contractAddress: Hex, user: Wallet) => {
    await freshBlock();
    return fhevm.helpers.decryptUint8({ euint8, contractAddress, userAddress: user.account.address });
  };

  const balanceOf = async (user: Wallet, asset: 'base' | 'quote') => {
    const handle = await vault.read.balanceOf([user.account.address, tokens[asset].wrapper.address]);
    return decrypt64(handle, vault.address, user);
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
    fillOf,
  };
}
