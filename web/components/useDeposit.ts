'use client';

// Gets test tokens, wraps them and deposits them: the order form's first step, and the balance table's button.
import type { Hex } from 'viem';

import { type Asset, erc20Abi, publicClient, vaultAbi, wrapperAbi } from '@/lib/config';
import { encryptValues } from '@/lib/fhe';
import { useVenue } from '@/lib/venue';
import { useWallet } from '@/lib/wallet';

import type { Arrival, Balances } from './useBalances';

export function useDeposit(balances: Balances) {
  const { account, write, sdk } = useWallet();
  const { vault: VAULT, tokens: TOKENS, amount: show, parse } = useVenue();

  return async (
    asset: Asset,
    amount: string,
    step: (s: string) => void,
    showTx: (label: string, hash: string) => void,
  ): Promise<Arrival> => {
    if (!account) throw new Error('Connect your wallet first.');
    const t = TOKENS[asset];
    const value = parse(asset, amount);
    if (value === 0n) throw new Error('Enter an amount above 0.');
    const txs: Arrival['txs'] = [];
    const tx = (label: string, hash: Hex) => {
      txs.push({ label, hash });
      showTx(label, hash);
    };
    const underlying = value * t.rate;
    if (t.mintable) {
      step(`1/5 Minting ${amount} ${t.underlyingSymbol} test tokens (free)…`);
      tx('mint', await write(t.underlying, erc20Abi, 'mint', [account, underlying]));
    } else {
      step(`1/5 Checking the ${t.symbol} in your wallet…`);
      const held = (await publicClient.readContract({
        address: t.underlying,
        abi: erc20Abi,
        functionName: 'balanceOf',
        args: [account],
      })) as bigint;
      if (held < underlying)
        throw new Error(
          `Your wallet holds ${show(asset, held / t.rate)} ${t.symbol}. To get some, buy it here first: what you buy goes into your encrypted balance, and you can sell it from there.`,
        );
    }
    step('2/5 Approving the wrapper…');
    tx('approve', await write(t.underlying, erc20Abi, 'approve', [t.wrapper, underlying]));
    step(`3/5 Wrapping into ${t.symbol} (the encrypted token)…`);
    tx('wrap', await write(t.wrapper, wrapperAbi, 'wrap', [account, underlying]));
    const isOp = (await publicClient.readContract({
      address: t.wrapper,
      abi: wrapperAbi,
      functionName: 'isOperator',
      args: [account, VAULT],
    })) as boolean;
    if (!isOp) {
      step('4/5 Letting the vault move your wrapped tokens for 24 hours…');
      const until = Math.floor(Date.now() / 1000) + 24 * 3600;
      tx('setOperator', await write(t.wrapper, wrapperAbi, 'setOperator', [VAULT, until]));
    }
    step('5/5 Encrypting the amount in your browser…');
    const { handles, inputProof } = await encryptValues(await sdk(), VAULT, account, [{ value, type: 'euint64' }]);
    step('5/5 Depositing…');
    tx('deposit', await write(VAULT, vaultAbi, 'deposit', [t.wrapper, handles[0], inputProof]));
    balances.deposited(asset);
    return { asset, txs, text: `Deposited ${amount} ${t.symbol}.` };
  };
}
