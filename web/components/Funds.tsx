'use client';

// Balances, "get test tokens and deposit", and withdraw.
import { useState } from 'react';

import { type Asset, vaultAbi } from '@/lib/config';
import { encryptValues } from '@/lib/fhe';
import { useVenue } from '@/lib/venue';
import { useWallet } from '@/lib/wallet';

import { Cipher } from './Cipher';
import { Status } from './Status';
import { useAction } from './useAction';
import { type Arrival, ASSETS, type Balances } from './useBalances';
import { useDeposit } from './useDeposit';

export function Funds({ balances, onChange }: { balances: Balances; onChange: () => void }) {
  const { account, guest, write, sdk } = useWallet();
  const { vault: VAULT, tokens: TOKENS, defaults, amount: show, parse } = useVenue();
  const { handles, clear } = balances;
  const deposit = useDeposit(balances);
  const [asset, setAsset] = useState<Asset>(defaults.depositAsset);
  const [amount, setAmount] = useState(defaults.deposit[defaults.depositAsset]);
  const [mode, setMode] = useState<'deposit' | 'withdraw'>('deposit');
  const act = useAction();
  const reveal = useAction();

  if (!account) return null;

  const decrypt = () => reveal.run(balances.decrypt);

  const submit = async () => {
    // The first deposit of a token is what an order was waiting for: the order form then comes into view.
    const first = ['never', 'short'].includes(balances.funding(asset, 1n));
    let arrival: Arrival | undefined;
    const done = await act.run(async (step, tx) => {
      const t = TOKENS[asset];
      if (mode === 'deposit') {
        arrival = await deposit(asset, amount, step, tx);
        onChange();
        return `${arrival.text} The amount went on chain encrypted.`;
      }
      const value = parse(asset, amount);
      if (value === 0n) throw new Error('Enter an amount above 0.');
      step('Encrypting the amount in your browser…');
      const { handles: h, inputProof } = await encryptValues(await sdk(), VAULT, account, [{ value, type: 'euint64' }]);
      step('Withdrawing…');
      tx('withdraw', await write(VAULT, vaultAbi, 'withdraw', [t.wrapper, h[0], inputProof]));
      onChange();
      return `Withdrawal sent to your wallet as ${t.symbol}. If you asked for more than your balance, the vault sends your whole balance instead of failing: a failure would tell everyone your balance was smaller.`;
    });
    if (done && first && arrival) balances.setArrival(arrival);
  };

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
              <td>{clear(a) !== undefined ? <b>{show(a, clear(a)!)}</b> : <span className="muted">hidden</span>}</td>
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
