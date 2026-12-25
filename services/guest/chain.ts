// The guest service's view of BSC testnet: plain transfers from its own wallet. It loads no Zama code, so it stays small.
import { createPublicClient, http, keccak256, TransactionReceiptNotFoundError, type Hex } from 'viem';
import type { PrivateKeyAccount } from 'viem/accounts';
import { bscTestnet } from 'viem/chains';

import { PRIMARY_RPC, rpcFallback } from '../../web/lib/rpc.ts';
import { AMOUNT, GAS } from './config.ts';
import type { Chain } from './guests.ts';

// Sending falls back to the second RPC too: it is always the same signed transaction, which counts once.
const client = createPublicClient({
  chain: bscTestnet,
  transport: http(PRIMARY_RPC, { retryCount: 2, timeout: 20_000, fetchFn: rpcFallback(PRIMARY_RPC, 8_000).fetchFn }),
});

export const chainId = () => client.getChainId();

export function connect(account: PrivateKeyAccount): Chain {
  return {
    balance: () => client.getBalance({ address: account.address }),
    gasPrice: () => client.getGasPrice(),
    nonce: () => client.getTransactionCount({ address: account.address }),
    async isNew(address) {
      const [balance, sent, code] = await Promise.all([
        client.getBalance({ address }),
        client.getTransactionCount({ address }),
        client.getCode({ address }),
      ]);
      return balance === 0n && sent === 0 && (code ?? '0x') === '0x';
    },
    async sign(to: Hex, nonce, gasPrice) {
      const raw = await account.signTransaction({
        type: 'legacy',
        chainId: bscTestnet.id,
        to,
        value: AMOUNT,
        gas: GAS,
        gasPrice,
        nonce,
      });
      return { raw, hash: keccak256(raw) };
    },
    async send(raw) {
      await client.sendRawTransaction({ serializedTransaction: raw });
    },
    receipt: (hash) =>
      client.getTransactionReceipt({ hash }).then(
        (r) => r.status,
        (e: unknown) => {
          if (e instanceof TransactionReceiptNotFoundError) return undefined;
          throw e;
        },
      ),
  };
}
