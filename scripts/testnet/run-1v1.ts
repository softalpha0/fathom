// The Sun 27 Dec milestone on BSC testnet: one deposit per side, one 1-vs-1 match, one withdraw.
// Alice (DEPLOYER_PRIVATE_KEY) buys cWBNBMock with cUSDCMock; Bob (TRADER_PRIVATE_KEY) sells.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';

import type { Abi, Address, Hex } from 'viem';
import { parseEther } from 'viem';

import {
  artifact,
  connect,
  CUSDC_MOCK,
  CWBNB_MOCK,
  DEPLOYMENT_FILE,
  publicClient,
  USDC_MOCK,
  WBNB_MOCK,
} from '../lib/chain.ts';

interface Deployment {
  contracts: { FathomVault: Address; FathomMarket: Address };
  market: { ladderFloor: string; tickSize: string; batchSeconds: string };
}
const dep = JSON.parse(readFileSync(DEPLOYMENT_FILE, 'utf8')) as Deployment;
const vault = { address: dep.contracts.FathomVault, abi: artifact('FathomVault', 'FathomVault.sol').abi };
const market = { address: dep.contracts.FathomMarket, abi: artifact('FathomMarket', 'FathomMarket.sol').abi };
const erc20 = artifact('MockERC20', 'mocks/MockERC20.sol').abi;
const wrapperAbi = artifact('MockConfidentialWrapper', 'mocks/MockConfidentialWrapper.sol').abi;
const TOP = BigInt(dep.market.ladderFloor) + 255n * BigInt(dep.market.tickSize);

const BUY_SIZE = 10_000n; // 0.01 BNB, 6 decimals
const SELL_SIZE = 4_000n; // 0.004 BNB
const QUOTE_DEPOSIT = BUY_SIZE * TOP; // enough to lock the buy at the top of the ladder
const BASE_DEPOSIT = SELL_SIZE;

const alice = await connect('DEPLOYER_PRIVATE_KEY');
const bob = await connect('TRADER_PRIVATE_KEY', { allowEmpty: true });
type Party = typeof alice;

// Bob needs a little tBNB for gas.
const bobBalance = await publicClient.getBalance({ address: bob.account.address });
if (bobBalance < parseEther('0.005')) {
  const hash = await alice.walletClient.sendTransaction({ to: bob.account.address, value: parseEther('0.01') });
  await publicClient.waitForTransactionReceipt({ hash });
  alice.log.push({ label: 'fund Bob with 0.01 tBNB for gas', hash, gasUsed: '21000', block: '' });
  console.log(`funded Bob: https://testnet.bscscan.com/tx/${hash}`);
}

const read = async <T>(c: { address: Address; abi: Abi }, functionName: string, args: readonly unknown[] = []) =>
  (await publicClient.readContract({ ...c, functionName, args })) as T;

async function decrypt(p: Party, handle: Hex, contractAddress: Address): Promise<bigint> {
  const clear = await p.sdk.decryption.decryptValues([{ encryptedValue: handle, contractAddress }]);
  return BigInt(clear[handle] as bigint | number);
}

/** Wraps test tokens (an ERC20 with an open mint) and deposits them into the vault in one confidential transfer. */
async function deposit(p: Party, name: string, token: Address, wrapper: Address, underlying: bigint, amount: bigint) {
  await p.send(token, erc20, 'mint', [p.account.address, underlying], `${name}: mint`);
  await p.send(token, erc20, 'approve', [wrapper, underlying], `${name}: approve`);
  await p.send(wrapper, wrapperAbi, 'wrap', [p.account.address, underlying], `${name}: wrap`);
  const { encryptedValues, inputProof } = await p.sdk.encrypt({
    values: [{ value: amount, type: 'euint64' }],
    contractAddress: wrapper,
    userAddress: p.account.address,
  });
  await p.send(
    wrapper,
    wrapperAbi,
    'confidentialTransferAndCall',
    [vault.address, encryptedValues[0], inputProof, '0x'],
    `${name}: deposit into vault`,
  );
}

async function place(p: Party, isBuy: boolean, size: bigint, tick: bigint, label: string) {
  const { encryptedValues, inputProof } = await p.sdk.encrypt({
    values: [
      { value: size, type: 'euint64' },
      { value: tick, type: 'euint8' },
    ],
    contractAddress: market.address,
    userAddress: p.account.address,
  });
  const id = await read<bigint>(market, 'orderCount');
  await p.send(market.address, market.abi, 'placeOrder', [isBuy, ...encryptedValues, inputProof], label);
  return id;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const chainNow = async () => (await publicClient.getBlock()).timestamp;

// Underlying amounts: USDCMock has 6 decimals (1:1); WBNBMock has 18, and the wrapper keeps 6 (1e12 : 1).
await deposit(alice, 'Alice cUSDCMock', USDC_MOCK, CUSDC_MOCK, QUOTE_DEPOSIT, QUOTE_DEPOSIT);
await deposit(bob, 'Bob cWBNBMock', WBNB_MOCK, CWBNB_MOCK, BASE_DEPOSIT * 10n ** 12n, BASE_DEPOSIT);

// Both orders must land in one batch: if fewer than 30 s are left, wait for the next one.
let batch = await read<bigint>(market, 'currentBatch');
let closesAt = await read<bigint>(market, 'batchClosesAt', [batch]);
if (closesAt - (await chainNow()) < 30n) {
  console.log(`waiting ${closesAt - (await chainNow())} s for a fresh batch`);
  while ((await read<bigint>(market, 'currentBatch')) === batch) await sleep(3000);
  batch = await read<bigint>(market, 'currentBatch');
  closesAt = await read<bigint>(market, 'batchClosesAt', [batch]);
}
const buyId = await place(alice, true, BUY_SIZE, 255n, 'Alice: place buy (size and limit encrypted)');
const sellId = await place(bob, false, SELL_SIZE, 0n, 'Bob: place sell (size and limit encrypted)');
for (const id of [buyId, sellId]) {
  const [, b] = await read<[Address, bigint]>(market, 'orderInfo', [id]);
  if (b !== batch) throw new Error(`order ${id} landed in batch ${b}, not ${batch}; run again`);
}

console.log(`batch ${batch} closes at ${closesAt}; waiting`);
while ((await chainNow()) < closesAt) await sleep(3000);
await alice.send(market.address, market.abi, 'settle', [batch], `settle batch ${batch}`);
const [, price] = await read<[boolean, bigint]>(market, 'batchInfo', [batch]);

const fillOf = async (p: Party, id: bigint) =>
  decrypt(p, (await read<Hex[]>(market, 'orderHandles', [id]))[3], market.address);
const balance = async (p: Party, token: Address) =>
  decrypt(p, await read<Hex>(vault, 'balanceOf', [p.account.address, token]), vault.address);

const aliceFill = await fillOf(alice, buyId);
const bobFill = await fillOf(bob, sellId);
const results = {
  price: price.toString(),
  aliceFill: aliceFill.toString(),
  bobFill: bobFill.toString(),
  aliceBase: (await balance(alice, CWBNB_MOCK)).toString(),
  aliceQuote: (await balance(alice, CUSDC_MOCK)).toString(),
  bobBase: (await balance(bob, CWBNB_MOCK)).toString(),
  bobQuote: (await balance(bob, CUSDC_MOCK)).toString(),
};
console.log(results);

// Bob takes his proceeds out of the vault to his own confidential balance.
const proceeds = BigInt(results.bobQuote);
const { encryptedValues, inputProof } = await bob.sdk.encrypt({
  values: [{ value: proceeds, type: 'euint64' }],
  contractAddress: vault.address,
  userAddress: bob.account.address,
});
await bob.send(vault.address, vault.abi, 'withdraw', [CUSDC_MOCK, encryptedValues[0], inputProof], 'Bob: withdraw');
const bobVaultAfter = await balance(bob, CUSDC_MOCK);

// Checks against what mode A must produce.
const expectedFill = SELL_SIZE; // the sell is the smaller side, so it fills in full
const checks = {
  fillsEqual: aliceFill === expectedFill && bobFill === expectedFill,
  aliceQuoteRefund: BigInt(results.aliceQuote) === QUOTE_DEPOSIT - expectedFill * price,
  bobProceeds: proceeds === expectedFill * price,
  bobVaultEmptyAfterWithdraw: bobVaultAfter === 0n,
};
console.log(checks);

const runAt = new Date().toISOString();
const out = `evidence/data/testnet/run-1v1-${runAt.slice(0, 10)}.json`;
mkdirSync('evidence/data/testnet', { recursive: true });
writeFileSync(
  out,
  JSON.stringify(
    {
      chainId: 97,
      runAt,
      contracts: dep.contracts,
      alice: alice.account.address,
      bob: bob.account.address,
      batch: batch.toString(),
      orders: {
        buy: { id: buyId.toString(), size: BUY_SIZE.toString(), limitTick: 255 },
        sell: { id: sellId.toString(), size: SELL_SIZE.toString(), limitTick: 0 },
      },
      results: { ...results, bobVaultQuoteAfterWithdraw: bobVaultAfter.toString() },
      checks,
      txs: [...alice.log, ...bob.log].sort((a, b) => Number(a.block) - Number(b.block)),
    },
    null,
    2,
  ) + '\n',
);
console.log(`wrote ${out}`);
process.exit(Object.values(checks).every(Boolean) ? 0 : 1);
