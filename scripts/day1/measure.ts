// Day 1 check 3: real receipts on chain 97 for compare+select, a 1-vs-1 match, and batches of 4, 8 and 16.
import { connect, publicClient } from '../lib/chain.ts';

const { account, sdk, deploy, send } = await connect();
const source = 'day1/MatchBench.sol';

// 1-vs-1 with real encrypted inputs, so the proof cost is included.
const one = await deploy('MatchBench', source);
for (const [isBuy, size, tick] of [
  [true, 10_000_000n, 6n],
  [false, 4_000_000n, 4n],
] as const) {
  const { encryptedValues, inputProof } = await sdk.encrypt({
    values: [
      { value: size, type: 'euint64' },
      { value: tick, type: 'euint8' },
    ],
    contractAddress: one.address,
    userAddress: account.address,
  });
  await send(one.address, one.abi, 'place', [isBuy, ...encryptedValues, inputProof], `place ${isBuy ? 'buy' : 'sell'}`);
}
await send(one.address, one.abi, 'compareSelect', [0n], 'compare + select');
await send(one.address, one.abi, 'settle', [true], '1-vs-1 full settlement');
const fill = (await publicClient.readContract({ ...one, functionName: 'fillOf', args: [true, 0n] })) as `0x${string}`;
const clear = await sdk.decryption.decryptValues([{ encryptedValue: fill, contractAddress: one.address }]);
console.log(`fill decrypts to ${clear[fill]} (expected 4000000)`);

for (const perSide of [2n, 4n, 8n]) {
  const bench = await deploy('MatchBench', source);
  await send(bench.address, bench.abi, 'seed', [perSide, perSide], `seed ${perSide * 2n} orders`);
  for (const full of [false, true]) {
    const label = `settle ${perSide * 2n} orders, ${full ? 'full settlement' : 'fills only'}`;
    try {
      await send(bench.address, bench.abi, 'settle', [full], label);
    } catch (error) {
      console.log(`${label}: FAILS, ${error instanceof Error ? error.message.split('\n')[0] : String(error)}`);
    }
  }
}
process.exit(0);
