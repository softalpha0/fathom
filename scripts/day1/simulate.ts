// Rehearses checks 1 and 2 on live chain 97 state with eth_simulateV1. Nothing is sent and no wallet is needed.
import type { Hex } from 'viem';
import { encodeDeployData, encodeFunctionData, getContractAddress, parseEther } from 'viem';

import { artifact, CUSDC_MOCK, publicClient, readOnlySdk, USDC_MOCK } from '../lib/chain.ts';

const from = '0x000000000000000000000000000000000000dEaD';
const start = await publicClient.getTransactionCount({ address: from });
const at = (offset: number) => getContractAddress({ from, nonce: BigInt(start + offset) });
const counter = artifact('FHECounter', 'day1/FHECounter.sol');
const erc20 = artifact('MockWBNB', 'mocks/MockWBNB.sol');
const wrapper = artifact('MockConfidentialWrapper', 'mocks/MockConfidentialWrapper.sol');

const { encryptedValues, inputProof } = await readOnlySdk().encrypt({
  values: [{ value: 42n, type: 'euint32' }],
  contractAddress: at(0),
  userAddress: from,
});
const fn = (abi: typeof erc20.abi, functionName: string, args: unknown[]) =>
  encodeFunctionData({ abi, functionName, args });
const WBNB = at(5);
const CWBNB = at(6);
const steps: [string, Hex | undefined, Hex][] = [
  ['deploy FHECounter', undefined, encodeDeployData(counter)],
  ['increment', at(0), fn(counter.abi, 'increment', [encryptedValues[0], inputProof])],
  ['mint USDCMock', USDC_MOCK, fn(erc20.abi, 'mint', [from, 10n ** 10n])],
  ['approve USDCMock', USDC_MOCK, fn(erc20.abi, 'approve', [CUSDC_MOCK, 10n ** 10n])],
  ['wrap to cUSDCMock', CUSDC_MOCK, fn(wrapper.abi, 'wrap', [from, 10n ** 10n])],
  ['deploy MockWBNB', undefined, encodeDeployData(erc20)],
  [
    'deploy cWBNBMock',
    undefined,
    encodeDeployData({ ...wrapper, args: [WBNB, 'Confidential WBNB (Mock)', 'cWBNBMock'] }),
  ],
  ['mint WBNBMock', WBNB, fn(erc20.abi, 'mint', [from, parseEther('25')])],
  ['approve WBNBMock', WBNB, fn(erc20.abi, 'approve', [CWBNB, parseEther('25')])],
  ['wrap to cWBNBMock', CWBNB, fn(wrapper.abi, 'wrap', [from, parseEther('25')])],
];
// viem types require `to`, but a call without it is a contract creation and works at runtime.
// eslint-disable-next-line @typescript-eslint/no-non-null-assertion
const calls = steps.map(([, to, data]) => ({ account: from, to: to!, data }));
const [block] = await publicClient.simulateBlocks({ blocks: [{ calls }] });
block.calls.forEach((call, i) => {
  console.log(
    `${steps[i][0]}: ${call.status}, gas ${call.gasUsed}${call.status === 'failure' ? ` ${call.data.slice(0, 74)}` : ''}`,
  );
});
process.exit(0);
