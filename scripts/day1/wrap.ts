// Day 1 check 2: wrap USDCMock into Zama's cUSDCMock, then deploy MockWBNB with its own wrapper and wrap some.
import type { Address } from 'viem';
import { parseEther, parseUnits } from 'viem';

import { artifact, connect, CUSDC_MOCK, publicClient, USDC_MOCK } from '../lib/chain.ts';

const { account, sdk, deploy, send } = await connect();
const erc20 = artifact('MockWBNB', 'mocks/MockWBNB.sol').abi;
const wrapperAbi = artifact('MockConfidentialWrapper', 'mocks/MockConfidentialWrapper.sol').abi;

async function wrap(symbol: string, token: Address, wrapper: Address, amount: bigint, expected: bigint) {
  await send(token, erc20, 'mint', [account.address, amount], `mint ${symbol}`);
  await send(token, erc20, 'approve', [wrapper, amount], `approve ${symbol}`);
  await send(wrapper, wrapperAbi, 'wrap', [account.address, amount], `wrap ${symbol}`);
  const handle = (await publicClient.readContract({
    address: wrapper,
    abi: wrapperAbi,
    functionName: 'confidentialBalanceOf',
    args: [account.address],
  })) as `0x${string}`;
  const clear = await sdk.decryption.decryptValues([{ encryptedValue: handle, contractAddress: wrapper }]);
  console.log(`c${symbol} balance decrypts to ${clear[handle]} (this run added ${expected}, 6 decimals)`);
}

await wrap('USDCMock', USDC_MOCK, CUSDC_MOCK, parseUnits('10000', 6), 10_000_000_000n);
const wbnb = await deploy('MockWBNB', 'mocks/MockWBNB.sol');
const cwbnb = await deploy('MockConfidentialWrapper', 'mocks/MockConfidentialWrapper.sol', [
  wbnb.address,
  'Confidential WBNB (Mock)',
  'cWBNBMock',
]);
await wrap('WBNBMock', wbnb.address, cwbnb.address, parseEther('25'), 25_000_000n);
process.exit(0);
