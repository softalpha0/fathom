// A wallet whose key is held by this browser, as an EIP-1193 provider like the ones browser extensions inject. It signs
// for BSC testnet only: every transaction carries chain 97, and typed data for any other chain is refused.
import type { EIP1193Provider, Hex } from 'viem';
import { createWalletClient } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';

import { chain, publicClient, transport } from './config';

export function localWallet(key: Hex) {
  const account = privateKeyToAccount(key);
  const wc = createWalletClient({ account, chain, transport });
  const request = async ({ method, params }: { method: string; params?: unknown[] }) => {
    const p = params ?? [];
    switch (method) {
      case 'eth_accounts':
      case 'eth_requestAccounts':
        return [account.address];
      case 'eth_chainId':
        return `0x${chain.id.toString(16)}`;
      case 'wallet_switchEthereumChain':
      case 'wallet_addEthereumChain':
        return null;
      case 'eth_sendTransaction': {
        const tx = p[0] as { to: Hex; data?: Hex; value?: Hex; gas?: Hex };
        return wc.sendTransaction({
          to: tx.to,
          data: tx.data,
          value: tx.value ? BigInt(tx.value) : undefined,
          gas: tx.gas ? BigInt(tx.gas) : undefined,
        });
      }
      case 'eth_signTypedData_v4': {
        const typed = JSON.parse(p[1] as string) as Parameters<typeof account.signTypedData>[0];
        if (Number(typed.domain?.chainId) !== chain.id) throw new Error('This wallet signs for BSC testnet only.');
        return account.signTypedData(typed);
      }
      case 'personal_sign':
      case 'eth_sign':
        throw new Error('This wallet does not sign messages.');
      default:
        return publicClient.request({ method, params } as never);
    }
  };
  const provider = { request, on: () => undefined, removeListener: () => undefined };
  return { address: account.address, provider: provider as unknown as EIP1193Provider };
}
