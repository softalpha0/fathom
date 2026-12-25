'use client';

// Balances, "get test tokens and deposit", and withdraw.
import type { Hex } from 'viem';
import { useCallback, useEffect, useState } from 'react';

import { type Asset, erc20Abi, publicClient, vaultAbi, wrapperAbi } from '@/lib/config';
import { DECRYPTING, decryptHandles, encryptValues } from '@/lib/fhe';
import { useVenue } from '@/lib/venue';
import { useWallet } from '@/lib/wallet';

import { Cipher } from './Cipher';
import { Status } from './Status';
import { useAction } from './useAction';

const ASSETS: Asset[] = ['base', 'quote'];

export function Funds({ refreshKey, onChange }: { refreshKey: number; onChange: () => void }) {
  const { account, guest, write, sdk } = useWallet();
  const { vault: VAULT, tokens: TOKENS, defaults, amount: show, parse } = useVenue();
  const [handles, setHandles] = useState<Record<Asset, Hex> | null>(null);
  const [clear, setClear] = useState<Partial<Record<Asset, bigint>>>({});
  const [asset, setAsset] = useState<Asset>(defaults.depositAsset);
  const [amount, setAmount] = useState(defaults.deposit[defaults.depositAsset]);
  const [mode, setMode] = useState<'deposit' | 'withdraw'>('deposit');
  const act = useAction();
  const reveal = useAction();

  const load = useCallback(async () => {
    if (!account) return;
    const [b, q] = (await publicClient.multicall({
      contracts: ASSETS.map((a) => ({
        address: VAULT,
        abi: vaultAbi,
        functionName: 'balanceOf',
        args: [account, TOKENS[a].wrapper],
      })),
      allowFailure: false,
    })) as Hex[];
    setHandles((old) => {
      // A new handle means a new value: forget the old cleartext.
      if (old && (old.base !== b || old.quote !== q)) setClear({});
      return { base: b, quote: q };
    });
    return { base: b, quote: q };
  }, [account, VAULT, TOKENS]);

  // Settlement changes the balance without a click here, so look again now and then.
  useEffect(() => {
    const look = () => void load().catch(() => undefined); // the next look tries again
    look();
    const poll = setInterval(look, 15_000);
    return () => clearInterval(poll);
  }, [load, refreshKey]);

  if (!account) return null;

  const decrypt = () =>
    reveal.run(async (step) => {
      step(DECRYPTING);
      const now = await load(); // the balance may have changed since the last look
      if (!now) return;
      const out = await decryptHandles(
        await sdk(),
        'balance',
        ASSETS.map((a) => ({ handle: now[a], contract: VAULT })),
      );
      setClear({ base: out.get(now.base), quote: out.get(now.quote) });
      return 'Decrypted in your browser.';
    });

  const submit = () =>
    act.run(async (step, tx) => {
      const t = TOKENS[asset];
      const value = parse(asset, amount);
      if (value === 0n) throw new Error('Enter an amount above 0.');
      if (mode === 'deposit') {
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
        const { handles: h, inputProof } = await encryptValues(await sdk(), VAULT, account, [
          { value, type: 'euint64' },
        ]);
        step('5/5 Depositing…');
        tx('deposit', await write(VAULT, vaultAbi, 'deposit', [t.wrapper, h[0], inputProof]));
        onChange();
        return `Deposited ${amount} ${t.symbol}. The amount went on chain encrypted.`;
      }
      step('Encrypting the amount in your browser…');
      const { handles: h, inputProof } = await encryptValues(await sdk(), VAULT, account, [{ value, type: 'euint64' }]);
      step('Withdrawing…');
      tx('withdraw', await write(VAULT, vaultAbi, 'withdraw', [t.wrapper, h[0], inputProof]));
      onChange();
      return `Withdrawal sent to your wallet as ${t.symbol}. If you asked for more than your balance, the vault sends your whole balance instead of failing: a failure would tell everyone your balance was smaller.`;
    });

  return (
    <section id="balance">
      <h2 className="label">Your encrypted balance</h2>
      <p className="small muted">
        Stored in the vault as ciphertext. Only you (and auditors you choose) can decrypt it. Test tokens, no value.
      </p>
      <table>
        <thead>
          <tr>
            <th>Token</th>
            <th>On chain (public)</th>
            <th>Decrypted (only you)</th>
          </tr>
        </thead>
        <tbody>
          {ASSETS.map((a) => (
            <tr key={a}>
              <th scope="row">{TOKENS[a].symbol}</th>
              <td>
                {!handles ? (
                  '…'
                ) : BigInt(handles[a]) === 0n ? (
                  <span className="muted">nothing yet</span>
                ) : (
                  <Cipher handle={handles[a]} />
                )}
              </td>
              <td>{clear[a] !== undefined ? <b>{show(a, clear[a])}</b> : <span className="muted">hidden</span>}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <button className="secondary" onClick={decrypt} disabled={reveal.busy || !handles}>
        {reveal.busy ? 'Decrypting…' : 'Decrypt my balance'}
      </button>
      <Status s={reveal} />

      <div className="seg" role="group" aria-label="Deposit or withdraw">
        <button
          aria-pressed={mode === 'deposit'}
          onClick={() => {
            if (mode === 'withdraw') setAmount(defaults.deposit[asset]); // the token may have changed meanwhile
            setMode('deposit');
          }}
        >
          Get test tokens + deposit
        </button>
        <button aria-pressed={mode === 'withdraw'} onClick={() => setMode('withdraw')}>
          Withdraw
        </button>
      </div>
      <div className="fields">
        <div>
          <label htmlFor="token">Token</label>
          <select
            id="token"
            value={asset}
            onChange={(e) => {
              const a = e.target.value as Asset;
              setAsset(a);
              if (mode === 'deposit') setAmount(defaults.deposit[a]);
            }}
          >
            {ASSETS.map((a) => (
              <option key={a} value={a}>
                {TOKENS[a].symbol}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor="amount">Amount</label>
          <input id="amount" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
        </div>
      </div>
      <p className="small muted">
        {mode === 'deposit'
          ? TOKENS[asset].mintable
            ? `Mints free test tokens, wraps them into the encrypted token and deposits them: ${guest ? 'up to 5 transactions, which your guest wallet signs by itself.' : 'up to 5 wallet confirmations the first time, 4 after.'}`
            : `Wraps ${TOKENS[asset].symbol} from your wallet into the encrypted token and deposits it: up to 4 wallet confirmations. This amount is public, because it leaves your wallet as an ordinary transfer. It goes in steps of ${show(asset, 1n)}.`
          : 'Sends tokens from the vault back to your wallet, as the encrypted token.'}
      </p>
      <button onClick={submit} disabled={act.busy}>
        {act.busy
          ? 'Working…'
          : mode === 'withdraw'
            ? 'Withdraw'
            : TOKENS[asset].mintable
              ? 'Get test tokens and deposit'
              : `Deposit ${TOKENS[asset].symbol}`}
      </button>
      <Status s={act} />
    </section>
  );
}
