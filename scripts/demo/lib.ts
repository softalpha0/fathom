// Shared steps for the BSC testnet demo and measurements. Real encrypted inputs from the Zama relayer SDK.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

import type { Abi, Address, Hex } from 'viem';
import { encodePacked, keccak256, parseEther, parseEventLogs, type TransactionReceipt } from 'viem';

import {
  artifact,
  CHAINLINK_BNB_USD,
  connect,
  connectKey,
  CUSDC_MOCK,
  CWBNB_MOCK,
  DEPLOYMENT_FILE,
  envKey,
  publicClient,
  USDC_MOCK,
  WBNB_MOCK,
} from '../lib/chain.ts';

export type Party = Awaited<ReturnType<typeof connect>>;
export interface Contract {
  address: Address;
  abi: Abi;
}

// Ladder shape: K = 10 ticks, $2 apart. Each batch centres its own ladder on the feed at its first order.
export const NUM_TICKS = 10;
export const TICK_SIZE = 2n;
const ONE_DAY = 86_400n;

const erc20 = artifact('MockERC20', 'mocks/MockERC20.sol').abi;
const wrapperAbi = artifact('MockConfidentialWrapper', 'mocks/MockConfidentialWrapper.sol').abi;
export const vaultAbi = artifact('FathomVault', 'FathomVault.sol').abi;
export const marketAbi = artifact('FathomMarket', 'FathomMarket.sol').abi;

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
export const chainNow = async () => (await publicClient.getBlock()).timestamp;
export const read = async <T>(c: Contract, functionName: string, args: readonly unknown[] = []) =>
  (await publicClient.readContract({ address: c.address, abi: c.abi, functionName, args })) as T;

interface MarketEvents {
  OrderPlaced: { orderId: bigint; batchId: bigint };
  LadderSet: { batchId: bigint; basePrice: bigint };
  BatchSettled: { price: bigint };
}

/**
 * The arguments of one of the market's events in a receipt. Read results this way right after a transaction: public
 * RPCs balance load across nodes, and a node that is a block behind returns old state.
 */
export function eventArgs<K extends keyof MarketEvents>(receipt: TransactionReceipt, eventName: K): MarketEvents[K] {
  const [event] = parseEventLogs({ abi: marketAbi, logs: receipt.logs, eventName }) as unknown as {
    args: MarketEvents[K];
  }[];
  return event.args;
}

/** Alice is DEPLOYER_PRIVATE_KEY; Bob is TRADER_PRIVATE_KEY (`pnpm wallet:trader` creates it). */
export async function parties() {
  const alice = await connect('DEPLOYER_PRIVATE_KEY');
  const bob = await connect('TRADER_PRIVATE_KEY', { allowEmpty: true });
  const bobBalance = await publicClient.getBalance({ address: bob.account.address });
  if (bobBalance < parseEther('0.005')) {
    const hash = await alice.walletClient.sendTransaction({ to: bob.account.address, value: parseEther('0.01') });
    await alice.confirm('Alice: send Bob 0.01 tBNB for gas', hash);
  }
  return { alice, bob };
}

const feedAbi = [
  {
    name: 'latestRoundData',
    type: 'function',
    stateMutability: 'view',
    inputs: [],
    outputs: [{ type: 'uint80' }, { type: 'int256' }, { type: 'uint256' }, { type: 'uint256' }, { type: 'uint80' }],
  },
] as const;

/** The live Chainlink answer (8 decimals). */
export async function feedAnswer(): Promise<bigint> {
  const [, answer] = await publicClient.readContract({
    address: CHAINLINK_BNB_USD,
    abi: feedAbi,
    functionName: 'latestRoundData',
  });
  return answer;
}

/**
 * Deploys the vault and the cWBNBMock / cUSDCMock market, lists both tokens, registers the market, then finalises
 * the vault: the lists freeze and ownership is renounced. Records the deployment.
 */
export async function deployFathom(alice: Party) {
  const vault = await alice.deploy('FathomVault', 'FathomVault.sol', [alice.account.address]);
  const market = await alice.deploy('FathomMarket', 'FathomMarket.sol', [
    vault.address,
    CWBNB_MOCK,
    CUSDC_MOCK,
    CHAINLINK_BNB_USD,
    TICK_SIZE,
    NUM_TICKS,
  ]);
  await alice.send(vault.address, vault.abi, 'addToken', [CWBNB_MOCK], 'vault.addToken(cWBNBMock)');
  await alice.send(vault.address, vault.abi, 'addToken', [CUSDC_MOCK], 'vault.addToken(cUSDCMock)');
  await alice.send(vault.address, vault.abi, 'setMarket', [market.address, true], 'vault.setMarket(market)');
  await alice.send(vault.address, vault.abi, 'finalize', [], 'vault.finalize() (lists frozen, owner renounced)');
  writeJson(DEPLOYMENT_FILE, {
    chainId: 97,
    deployedAt: new Date().toISOString(),
    deployer: alice.account.address,
    contracts: { FathomVault: vault.address, FathomMarket: market.address },
    finalized: true,
    market: { base: CWBNB_MOCK, quote: CUSDC_MOCK, feed: CHAINLINK_BNB_USD, tickSize: TICK_SIZE, numTicks: NUM_TICKS },
    txs: [...alice.log],
  });
  return { vault: { address: vault.address, abi: vaultAbi }, market: { address: market.address, abi: marketAbi } };
}

/** A batch's ladder: the fixed one once it has an order, or the one the next order would fix. */
export async function ladderOf(market: Contract, batch: bigint) {
  const [basePrice, tickSize, numTicks] = await read<[bigint, bigint, number]>(market, 'batchLadder', [batch]);
  if (basePrice === 0n) throw new Error(`batch ${batch} has no ladder`);
  return { basePrice, tickSize, numTicks };
}

/**
 * Extra testnet wallets for the 6 + 6 measurement, which needs six different addresses per side. Each key is
 * derived from DEPLOYER_PRIVATE_KEY and a label, so it is never stored and can be re-derived; it is never printed.
 * Each wallet is topped up from Alice with a little tBNB for gas.
 */
export async function helpers(alice: Party, count: number) {
  const out: Party[] = [];
  for (let i = 0; i < count; i++) {
    const key = keccak256(encodePacked(['bytes32', 'string'], [envKey('DEPLOYER_PRIVATE_KEY'), `fathom-helper-${i}`]));
    const p = await connectKey(key, { allowEmpty: true });
    if ((await publicClient.getBalance({ address: p.account.address })) < parseEther('0.003')) {
      const hash = await alice.walletClient.sendTransaction({ to: p.account.address, value: parseEther('0.006') });
      await alice.confirm(`Alice: send helper ${i} 0.006 tBNB for gas`, hash);
    }
    out.push(p);
  }
  return out;
}

export function loadDeployment() {
  if (!existsSync(DEPLOYMENT_FILE)) throw new Error(`No ${DEPLOYMENT_FILE}: run pnpm deploy:bsctestnet first.`);
  const d = JSON.parse(readFileSync(DEPLOYMENT_FILE, 'utf8')) as {
    deployer: Address;
    contracts: { FathomVault: Address; FathomMarket: Address };
  };
  return {
    deployer: d.deployer,
    vault: { address: d.contracts.FathomVault, abi: vaultAbi },
    market: { address: d.contracts.FathomMarket, abi: marketAbi },
  };
}

export const TOKENS = {
  // USDCMock has 6 decimals (rate 1); WBNBMock has 18 and its wrapper keeps 6 (rate 10^12).
  quote: { name: 'cUSDCMock', underlying: USDC_MOCK, wrapper: CUSDC_MOCK, rate: 1n },
  base: { name: 'cWBNBMock', underlying: WBNB_MOCK, wrapper: CWBNB_MOCK, rate: 10n ** 12n },
} as const;

/** Encrypts the amount of one deposit. */
export async function encryptDeposit(p: Party, vault: Contract, amount: bigint, signal?: AbortSignal) {
  return p.sdk.encrypt(
    {
      values: [{ value: amount, type: 'euint64' }],
      contractAddress: vault.address,
      userAddress: p.account.address,
    },
    { signal },
  );
}

/**
 * Mints test tokens (open faucet), wraps them, makes the vault an operator for a day, and deposits. `encrypted`: the
 * amount from encryptDeposit, for a caller that must not wait for the relayer here.
 */
export async function deposit(
  p: Party,
  who: string,
  vault: Contract,
  asset: 'base' | 'quote',
  amount: bigint,
  encrypted?: Awaited<ReturnType<typeof encryptDeposit>>,
) {
  const t = TOKENS[asset];
  const underlying = amount * t.rate;
  await p.send(t.underlying, erc20, 'mint', [p.account.address, underlying], `${who}: mint ${t.name} underlying`);
  await p.send(t.underlying, erc20, 'approve', [t.wrapper, underlying], `${who}: approve wrapper`);
  await p.send(t.wrapper, wrapperAbi, 'wrap', [p.account.address, underlying], `${who}: wrap into ${t.name}`);
  const until = (await chainNow()) + ONE_DAY;
  await p.send(t.wrapper, wrapperAbi, 'setOperator', [vault.address, until], `${who}: setOperator(vault)`);
  const { encryptedValues, inputProof } = encrypted ?? (await encryptDeposit(p, vault, amount));
  await p.send(
    vault.address,
    vault.abi,
    'deposit',
    [t.wrapper, encryptedValues[0], inputProof],
    `${who}: deposit ${t.name}`,
  );
}

/** Encrypts size and limit for one order. Slow next to sending it, so batches are encrypted before the window. */
export async function encryptOrder(p: Party, market: Contract, size: bigint, tick: number, signal?: AbortSignal) {
  return p.sdk.encrypt(
    {
      values: [
        { value: size, type: 'euint64' },
        { value: BigInt(tick), type: 'euint8' },
      ],
      contractAddress: market.address,
      userAddress: p.account.address,
    },
    { signal },
  );
}

export async function sendOrder(
  p: Party,
  label: string,
  market: Contract,
  isBuy: boolean,
  { encryptedValues, inputProof }: Awaited<ReturnType<typeof encryptOrder>>,
) {
  const receipt = await p.send(
    market.address,
    market.abi,
    'placeOrder',
    [isBuy, ...encryptedValues, inputProof],
    label,
  );
  const { orderId, batchId } = eventArgs(receipt, 'OrderPlaced');
  return { id: orderId, batch: batchId, hash: receipt.transactionHash };
}

export async function placeOrder(
  p: Party,
  label: string,
  market: Contract,
  isBuy: boolean,
  size: bigint,
  tick: number,
) {
  return sendOrder(p, label, market, isBuy, await encryptOrder(p, market, size, tick));
}

export async function withdraw(p: Party, who: string, vault: Contract, asset: 'base' | 'quote', amount: bigint) {
  const { encryptedValues, inputProof } = await p.sdk.encrypt({
    values: [{ value: amount, type: 'euint64' }],
    contractAddress: vault.address,
    userAddress: p.account.address,
  });
  const t = TOKENS[asset];
  await p.send(
    vault.address,
    vault.abi,
    'withdraw',
    [t.wrapper, encryptedValues[0], inputProof],
    `${who}: withdraw ${t.name}`,
  );
}

/** Waits until the current batch has at least `seconds` left, so a group of orders lands in one batch. */
export async function freshBatch(market: Contract, seconds: bigint) {
  for (;;) {
    const batch = await read<bigint>(market, 'currentBatch');
    const closesAt = await read<bigint>(market, 'batchClosesAt', [batch]);
    const left = closesAt - (await chainNow());
    if (left >= seconds) return batch;
    console.log(`batch ${batch} has ${left} s left; waiting for the next one`);
    await sleep(Number(left + 3n) * 1000);
  }
}

export async function settleWhenClosed(p: Party, market: Contract, batch: bigint, label: string) {
  const closesAt = await read<bigint>(market, 'batchClosesAt', [batch]);
  for (let left = closesAt - (await chainNow()); left >= 0n; left = closesAt - (await chainNow())) {
    console.log(`waiting ${left} s for batch ${batch} to close`);
    await sleep(15_000);
  }
  const receipt = await p.send(market.address, market.abi, 'settle', [batch], label);
  return { receipt, price: eventArgs(receipt, 'BatchSettled').price };
}

export async function decrypt(p: Party, handle: Hex, contractAddress: Address, signal?: AbortSignal): Promise<bigint> {
  const clear = await p.sdk.decryption.decryptValues([{ encryptedValue: handle, contractAddress }], { signal });
  return BigInt(clear[handle] as bigint | number);
}

export function writeJson(path: string, data: unknown) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(data, (_k, v: unknown) => (typeof v === 'bigint' ? v.toString() : v), 2) + '\n');
  console.log(`wrote ${path}`);
}
