// Day 1 check 1: deploy FHECounter to chain 97, add an encrypted value, decrypt it as the user.
import { connect, publicClient } from '../lib/chain.ts';

const { account, sdk, deploy, send } = await connect();
const counter = await deploy('FHECounter', 'day1/FHECounter.sol');
for (const value of [40n, 2n]) {
  const { encryptedValues, inputProof } = await sdk.encrypt({
    values: [{ value, type: 'euint32' }],
    contractAddress: counter.address,
    userAddress: account.address,
  });
  await send(counter.address, counter.abi, 'increment', [encryptedValues[0], inputProof], `increment(${value})`);
}
const handle = (await publicClient.readContract({ ...counter, functionName: 'getCount' })) as `0x${string}`;
const clear = await sdk.decryption.decryptValues([{ encryptedValue: handle, contractAddress: counter.address }]);
console.log(`decrypted count: ${clear[handle]} (expected 42)`);
// The SDK returns a number for euint32 and a bigint for euint64.
process.exit(Number(clear[handle]) === 42 ? 0 : 1);
