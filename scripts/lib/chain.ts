import { existsSync, readFileSync } from 'node:fs';

import { memoryStorage, ZamaSDK } from '@zama-fhe/sdk';
import { bscTestnet as zamaBscTestnet } from '@zama-fhe/sdk/chains';
import { node } from '@zama-fhe/sdk/node';
import { createConfig } from '@zama-fhe/sdk/viem';
import type { Abi, Hex } from 'viem';
import { createPublicClient, createWalletClient, http } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { bscTestnet } from 'viem/chains';

if (existsSync('.env')) process.loadEnvFile('.env');

// An empty value in .env should fall back too, so this is || and not ??.
// eslint-disable-next-line @typescript-eslint/prefer-nullish-coalescing
export const RPC_URL = process.env.BSC_TESTNET_RPC_URL || 'https://bsc-testnet-rpc.publicnode.com';

// Source: https://docs.zama.org/protocol/addresses/testnet/apps (checked 2026-12-18)
export const CUSDC_MOCK = '0xbD875FBC6048461f703691793049Da082CeF9e78';
export const USDC_MOCK = '0xF468c93b4F9c5Fc72698d0674B7C5c61ceD124DC';

const transport = http(RPC_URL, { retryCount: 5, timeout: 60_000 });
export const publicClient = createPublicClient({ chain: bscTestnet, transport });

const zamaChain = { ...zamaBscTestnet, network: RPC_URL };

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

/** Loads the testnet key from .env. The key is never printed. */
export async function connect() {
  // Wallets export keys with or without the 0x prefix.
  const key = `0x${(process.env.DEPLOYER_PRIVATE_KEY ?? '').trim().replace(/^0x/i, '')}`;
  if (!/^0x[0-9a-fA-F]{64}$/.test(key)) {
    throw new Error('DEPLOYER_PRIVATE_KEY is missing or malformed in .env (see .env.example).');
  }
  const chainId = await publicClient.getChainId();
  if (chainId !== 97) throw new Error(`Refusing to run: RPC is chain ${chainId}, expected BSC testnet (97).`);
  const account = privateKeyToAccount(key as Hex);
  const balance = await publicClient.getBalance({ address: account.address });
  console.log(`wallet ${account.address}, ${Number(balance) / 1e18} tBNB`);
  if (balance === 0n) throw new Error('Wallet has no tBNB. Fund it from a BSC testnet faucet first.');
  const walletClient = createWalletClient({ account, chain: bscTestnet, transport });
  const sdk = new ZamaSDK(
    createConfig({
      chains: [zamaChain],
      publicClient,
      walletClient,
      storage: memoryStorage,
      relayers: { [zamaChain.id]: node() },
    }),
  );

  async function confirm(label: string, hash: Hex) {
    const receipt = await publicClient.waitForTransactionReceipt({ hash });
    console.log(`${label}: ${receipt.status}, gas ${receipt.gasUsed}, https://testnet.bscscan.com/tx/${hash}`);
    if (receipt.status !== 'success') throw new Error(`${label} reverted`);
    return receipt;
  }
  async function deploy(name: string, source: string, args: readonly unknown[] = []) {
    const { abi, bytecode } = artifact(name, source);
    const hash = await walletClient.deployContract({ abi, bytecode, args });
    const receipt = await confirm(`deploy ${name}`, hash);
    const address = receipt.contractAddress;
    if (!address) throw new Error(`No address for ${name}`);
    console.log(`  ${name} at ${address}`);
    return { address, abi };
  }
  async function send(address: Hex, abi: Abi, functionName: string, args: readonly unknown[], label = functionName) {
    const { request } = await publicClient.simulateContract({ account, address, abi, functionName, args });
    return confirm(label, await walletClient.writeContract(request));
  }
  return { account, sdk, deploy, send };
}

export function artifact(name: string, source: string): { abi: Abi; bytecode: Hex } {
  return JSON.parse(readFileSync(`artifacts/contracts/${source}/${name}.json`, 'utf8')) as { abi: Abi; bytecode: Hex };
}
