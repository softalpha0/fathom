import { FEED_ANSWER, NUM_TICKS, TICK_SIZE, deployFathom, type Wallet } from '../helpers/fathom.ts';

export const MAX_ORDERS = 12;

/** The usual local setup (test/helpers/fathom.ts), with HiddenSideMarket allowed in the vault too. */
export async function deployHidden() {
  const f = await deployFathom({ finalize: false });
  const { viem, vault, tokens, feed, fhevm, publicClient, testClient } = f;
  const hidden = await viem.deployContract('HiddenSideMarket', [
    vault.address,
    tokens.base.wrapper.address,
    tokens.quote.wrapper.address,
    feed.address,
    TICK_SIZE,
    NUM_TICKS,
    BigInt(MAX_ORDERS),
  ]);
  await vault.write.setMarket([hidden.address, true]);
  await vault.write.finalize();

  async function placeHidden(user: Wallet, isBuy: boolean, size: bigint, tick: number) {
    const { encryptedValues, inputProof } = await fhevm.client.encryptValues({
      values: [
        { type: 'ebool', value: isBuy },
        { type: 'euint64', value: size },
        { type: 'euint8', value: BigInt(tick) },
      ],
      contractAddress: hidden.address,
      userAddress: user.account.address,
    });
    const id = await hidden.read.orderCount();
    const hash = await hidden.write.placeOrder(
      [encryptedValues[0], encryptedValues[1], encryptedValues[2], inputProof],
      { account: user.account },
    );
    return { id, hash };
  }

  /** Moves the chain to the start of the next batch and returns the batch that closed. */
  async function closeHidden() {
    const batch = await hidden.read.currentBatch();
    const closesAt = await hidden.read.batchClosesAt([batch]);
    const now = (await publicClient.getBlock()).timestamp;
    if (closesAt > now) await testClient.setNextBlockTimestamp({ timestamp: closesAt });
    await testClient.mine({ blocks: 1 });
    await feed.write.set([FEED_ANSWER]);
    return batch;
  }
  return { ...f, hidden, placeHidden, closeHidden };
}
