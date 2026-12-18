// Runs Day 1 checks against live chain 97 without a wallet: nothing is sent, only eth_estimateGas / eth_call.
import type { Hex } from 'viem';
import { BaseError, decodeErrorResult, encodeDeployData, getContractAddress, parseAbi } from 'viem';

import { artifact, publicClient, readOnlySdk } from '../lib/chain.ts';

const CALLER = '0x000000000000000000000000000000000000dEaD';
const HCU_LIMIT = '0x7bDfa66E82659de3e47C6bc69E97B82f7142441E'; // docs.zama.org/protocol/addresses/testnet/core
const BNB_USD = '0x2514895c72f50D8bd4B4F9b1110F0D6bD2c97526'; // docs.chain.link, BNB Chain Testnet

const limitErrors = parseAbi(['error HCUTransactionLimitExceeded()', 'error HCUTransactionDepthLimitExceeded()']);

function revertData(error: unknown): Hex | undefined {
  let data: Hex | undefined;
  if (error instanceof BaseError) {
    error.walk((inner) => {
      const candidate = (inner as { data?: unknown }).data;
      if (typeof candidate === 'string' && candidate.startsWith('0x')) data = candidate as Hex;
      return false;
    });
  }
  return data;
}
function reason(error: unknown): string {
  const data = revertData(error);
  if (!data) return error instanceof Error ? error.message.split('\n')[0] : String(error);
  try {
    return decodeErrorResult({ abi: limitErrors, data }).errorName;
  } catch {
    return `revert data ${data.slice(0, 10)}`;
  }
}

console.log('chain', await publicClient.getChainId());
for (const functionName of ['getMaxHCUPerTx', 'getMaxHCUDepthPerTx', 'getGlobalHCUCapPerBlock'] as const) {
  const abi = parseAbi([
    'function getMaxHCUPerTx() view returns (uint256)',
    'function getMaxHCUDepthPerTx() view returns (uint256)',
    'function getGlobalHCUCapPerBlock() view returns (uint256)',
  ]);
  console.log(functionName, await publicClient.readContract({ address: HCU_LIMIT, abi, functionName }));
}
const round = await publicClient.readContract({
  address: BNB_USD,
  abi: parseAbi(['function latestRoundData() view returns (uint80,int256,uint256,uint256,uint80)']),
  functionName: 'latestRoundData',
});
console.log('BNB/USD', Number(round[1]) / 1e8, 'updated', new Date(Number(round[3]) * 1000).toISOString());

// 1. Real relayer encryption, proof checked by the live InputVerifier inside a simulated constructor.
const nonce = await publicClient.getTransactionCount({ address: CALLER });
const contractAddress = getContractAddress({ from: CALLER, nonce: BigInt(nonce) });
const started = Date.now();
const { encryptedValues, inputProof } = await readOnlySdk().encrypt({
  values: [{ value: 42n, type: 'euint64' }],
  contractAddress,
  userAddress: CALLER,
});
console.log(`relayer encryption ok in ${Date.now() - started} ms, handle ${encryptedValues[0]}`);
const input = artifact('InputProbe', 'day1/MatchBench.sol');
const good = encodeDeployData({ ...input, args: [encryptedValues[0], inputProof] });
console.log('valid proof:', await publicClient.estimateGas({ account: CALLER, data: good }).then(String, reason));
const forged = encodeDeployData({ ...input, args: [`0x${'11'.repeat(32)}`, inputProof] });
console.log(
  'forged handle:',
  await publicClient.estimateGas({ account: CALLER, data: forged }).then(
    (g) => `ACCEPTED ${g}`,
    (e: unknown) => `rejected (${reason(e)})`,
  ),
);

// 2. Matching, as a difference between "seed only" and "seed + settle" constructors.
const bench = artifact('MatchProbe', 'day1/MatchBench.sol');
const estimate = (buys: number, sells: number, mode: number) =>
  publicClient.estimateGas({
    account: CALLER,
    data: encodeDeployData({ ...bench, args: [BigInt(buys), BigInt(sells), mode] }),
  });
console.log('\nbuys sells | fills only gas | full settlement gas');
for (const [b, s] of [
  [1, 1],
  [2, 2],
  [4, 4],
  [6, 6],
  [8, 8],
  [10, 2],
  [12, 4],
  [15, 1],
] as const) {
  const seed = await estimate(b, s, 0).catch(reason);
  const cells = [];
  for (const mode of [1, 2]) {
    const total = await estimate(b, s, mode).catch(reason);
    cells.push(typeof total === 'bigint' && typeof seed === 'bigint' ? String(total - seed) : `FAILS: ${total}`);
  }
  console.log(`${b} ${s} | ${cells.join(' | ')}`);
}
process.exit(0);
