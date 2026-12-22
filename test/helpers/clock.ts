import type { network } from 'hardhat';

type Conn = Awaited<ReturnType<typeof network.create>>;

const CLOCK_LEAD = 15n;

/**
 * The mock rejects a decryption whose signed start time is more than 3 s ahead of the latest block, and the local
 * chain only makes blocks on demand. Under load, signing alone can take longer than that, so call this before each
 * decryption: it keeps the chain clock up to 15 s ahead of the wall clock.
 */
export async function freshBlock({ viem }: Conn) {
  const testClient = await viem.getTestClient();
  const publicClient = await viem.getPublicClient();
  const target = BigInt(Math.floor(Date.now() / 1000)) + CLOCK_LEAD;
  const latest = (await publicClient.getBlock()).timestamp;
  if (latest < target) await testClient.setNextBlockTimestamp({ timestamp: target });
  await testClient.mine({ blocks: 1 });
}
