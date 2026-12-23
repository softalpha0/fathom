import { existsSync, readFileSync } from 'node:fs';

import { memoryStorage, ZamaSDK } from '@zama-fhe/sdk';
import { bscTestnet as zamaBscTestnet } from '@zama-fhe/sdk/chains';
import { node } from '@zama-fhe/sdk/node';
import { createConfig } from '@zama-fhe/sdk/viem';
import type { Abi, EIP1193Provider, Hex } from 'viem';
import { createPublicClient, createWalletClient, http } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { bscTestnet } from 'viem/chains';

import { PRIMARY_RPC, rpcFallback } from '../../web/lib/rpc.ts';
import { sendGate } from './send-gate.ts';

if (existsSync('.env')) process.loadEnvFile('.env');

// BNB Chain's own endpoint: publicnode refused sends with "txpool is full" on 20 Dec 2026 and drops old receipts.
// An empty value in .env should fall back too, so this is || and not ??.
// eslint-disable-next-line @typescript-eslint/prefer-nullish-coalescing
export const RPC_URL = process.env.BSC_TESTNET_RPC_URL || PRIMARY_RPC;

// Source: https://docs.zama.org/protocol/addresses/testnet/apps (checked 2026-12-18)
export const CUSDC_MOCK = '0xbD875FBC6048461f703691793049Da082CeF9e78';
export const USDC_MOCK = '0xF468c93b4F9c5Fc72698d0674B7C5c61ceD124DC';

// Waits 1, 2, 4 ... 32 s between tries: about a minute of lost connection does not end a run.
const sendTransport = (fetchFn?: typeof fetch) =>
  http(RPC_URL, { retryCount: 6, retryDelay: 1000, timeout: 60_000, fetchFn });
const transport = sendTransport();
// Reads fall back to a second RPC when this one does not answer (some networks block port 8545). Transactions are
// sent through RPC_URL only.
const readTransport = http(RPC_URL, {
  retryCount: 6,
  retryDelay: 1000,
  timeout: 60_000,
  fetchFn: rpcFallback(RPC_URL, 15_000).fetchFn,
});
export const publicClient = createPublicClient({ chain: bscTestnet, transport: readTransport });

const readProvider = {
  request: publicClient.request,
  on: () => undefined,
  removeListener: () => undefined,
} as unknown as EIP1193Provider;
const zamaChain = { ...zamaBscTestnet, network: readProvider };

/** Encryption needs no wallet. The SDK here is read-only. */
export function readOnlySdk(): ZamaSDK {
  // The viem adapter needs a wallet client object, but encryption does not need an account on it.
  const walletClient = createWalletClient({ chain: bscTestnet, transport });
  return new ZamaSDK(
    createConfig({
      chains: [zamaChain],
      publicClient,
      walletClient,
      storage: memoryStorage,
      relayers: { [zamaChain.id]: node() },
    }),
  );
}

/** Loads a testnet key from .env (DEPLOYER_PRIVATE_KEY by default). The key is never printed. */
export async function connect(envVar = 'DEPLOYER_PRIVATE_KEY', opts: { allowEmpty?: boolean } = {}) {
  return connectKey(envKey(envVar), opts);
}

/** A key from .env, normalised: wallets export keys with or without the 0x prefix. Never printed. */
export function envKey(envVar: string): Hex {
  const key = `0x${(process.env[envVar] ?? '').trim().replace(/^0x/i, '')}`;
  if (!/^0x[0-9a-fA-F]{64}$/.test(key)) {
    throw new Error(`${envVar} is missing or malformed in .env (see .env.example).`);
  }
  return key as Hex;
}

/** Connects a wallet for a key held in memory only. The key is never printed. */
export async function connectKey(key: Hex, opts: { allowEmpty?: boolean; maySend?: () => boolean } = {}) {
  const chainId = await publicClient.getChainId();
  if (chainId !== 97) throw new Error(`Refusing to run: RPC is chain ${chainId}, expected BSC testnet (97).`);
  const account = privateKeyToAccount(key);
  const balance = await publicClient.getBalance({ address: account.address });
  console.log(`wallet ${account.address}, ${Number(balance) / 1e18} tBNB`);
  if (balance === 0n && !opts.allowEmpty)
    throw new Error('Wallet has no tBNB. Fund it from a BSC testnet faucet first.');
  const walletClient = createWalletClient({
    account,
    chain: bscTestnet,
    transport: opts.maySend ? sendTransport(sendGate(opts.maySend)) : transport,
  });
  const sdk = new ZamaSDK(
    createConfig({
      chains: [zamaChain],
      publicClient,
      walletClient,
      storage: memoryStorage,
      relayers: { [zamaChain.id]: node() },
    }),
  );

  const log: TxRecord[] = [];
  async function confirm(label: string, hash: Hex) {
    const receipt = await publicClient.waitForTransactionReceipt({ hash });
    console.log(`${label}: ${receipt.status}, gas ${receipt.gasUsed}, https://testnet.bscscan.com/tx/${hash}`);
    if (receipt.status !== 'success') throw new Error(`${label} reverted`);
    log.push({ label, hash, gasUsed: receipt.gasUsed.toString(), block: receipt.blockNumber.toString() });
    return receipt;
  }
  async function deploy(name: string, source: string, args: readonly unknown[] = []) {
    const { abi, bytecode } = artifact(name, source);
    const hash = await retryRejected(() => walletClient.deployContract({ abi, bytecode, args }));
    const receipt = await confirm(`deploy ${name}`, hash);
    const address = receipt.contractAddress;
    if (!address) throw new Error(`No address for ${name}`);
    console.log(`  ${name} at ${address}`);
    return { address, abi };
  }
  async function send(address: Hex, abi: Abi, functionName: string, args: readonly unknown[], label = functionName) {
    const { request } = await publicClient.simulateContract({ account, address, abi, functionName, args });
    return confirm(label, await retryRejected(() => walletClient.writeContract(request)));
  }
  return { account, sdk, walletClient, deploy, send, confirm, log };
}

/**
 * Public RPCs sometimes refuse a new transaction with "txpool is full". A refused transaction was never accepted,
 * so sending it again cannot double-send. Any other error is thrown at once.
 */
async function retryRejected<T>(sendTx: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await sendTx();
    } catch (e) {
      if (attempt >= 8 || !String(e).includes('txpool is full')) throw e;
      console.log(`  RPC refused the transaction (txpool is full); retry ${attempt} in 15 s`);
      await new Promise((r) => setTimeout(r, 15_000));
    }
  }
}

export interface TxRecord {
  label: string;
  hash: Hex;
  gasUsed: string;
  block: string;
}

export function artifact(name: string, source: string): { abi: Abi; bytecode: Hex } {
  return JSON.parse(readFileSync(`artifacts/contracts/${source}/${name}.json`, 'utf8')) as { abi: Abi; bytecode: Hex };
}

// Source: https://docs.chain.link/data-feeds/price-feeds/addresses?network=bnb-chain&page=1 (BNB Chain Testnet,
// BNB / USD, checked 2026-12-18).
export const CHAINLINK_BNB_USD = '0x2514895c72f50D8bd4B4F9b1110F0D6bD2c97526';

// Deployed by scripts/day1/wrap.ts on 2026-12-18 (docs/JUDGES.md).
export const WBNB_MOCK = '0xca5661c2c8f758ee63151f97a5f22e24a58d769b';
export const CWBNB_MOCK = '0x373ac6e742e835c66a3eb3114069e7f66e2c751d';

export const DEPLOYMENT_FILE = 'evidence/data/deployments/bsctestnet.json';
