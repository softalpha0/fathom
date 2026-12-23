'use client';

import type { Address } from 'viem';
import { isAddress } from 'viem';
import { Fragment, useCallback, useEffect, useState } from 'react';

import { Facts } from '@/components/Facts';
import { Status } from '@/components/Status';
import { useAction } from '@/components/useAction';
import { addressUrl, chain, publicClient, REPO_URL, short, VAULT, vaultAbi } from '@/lib/config';
import { useWallet } from '@/lib/wallet';

export default function Auditor() {
  const { account, chainId, write } = useWallet();
  const [auditors, setAuditors] = useState<Address[]>();
  const [input, setInput] = useState('');
  const act = useAction();

  const load = useCallback(async () => {
    if (!account) return;
    setAuditors(
      (await publicClient.readContract({
        address: VAULT,
        abi: vaultAbi,
        functionName: 'auditorsOf',
        args: [account],
      })) as Address[],
    );
  }, [account]);

  useEffect(() => {
    void load();
  }, [load]);

  const grant = () =>
    act.run(async (step, tx) => {
      const a = input.trim();
      if (!isAddress(a)) throw new Error('Enter a 0x address.');
      step('Granting…');
      tx('grantAuditor', await write(VAULT, vaultAbi, 'grantAuditor', [a]));
      setInput('');
      await load();
      return `${short(a)} can now decrypt your balances and fills written from now on.`;
    });

  const revoke = (a: Address) =>
    act.run(async (step, tx) => {
      step('Revoking…');
      tx('revokeAuditor', await write(VAULT, vaultAbi, 'revokeAuditor', [a]));
      await load();
      return `${short(a)} can no longer decrypt values written from now on.`;
    });

  return (
    <main className="wrap">
      <div className="title">
        <div>
          <h1>Auditor access</h1>
          <p className="muted">
            Let an accountant, a fund admin or a regulator see your numbers, without letting them trade.
          </p>
        </div>
        <div className="tags">
          <span className="tag">Test tokens, no value</span>
          <span className="tag">BSC testnet</span>
        </div>
      </div>

      <div className="two page">
        <section>
          <h2 className="label">What an auditor can and can&apos;t do</h2>
          <Facts
            rows={[
              ['Can', 'decrypt your vault balances and your fills, from the moment you grant access.'],
              ["Can't see", 'your order sizes, limits or locked amounts.'],
              [
                "Can't move",
                <Fragment key="move">
                  anything: withdraw, place or cancel orders all act only on the caller&apos;s own account. Tested on
                  BSC testnet as attack 10 (
                  <a href={`${REPO_URL}/blob/main/test/attacks/10-auditor-withdraw.ts`}>test</a>,{' '}
                  <a href={`${REPO_URL}/blob/main/docs/JUDGES.md`}>transactions</a>).
                </Fragment>,
              ],
              [
                'Revoking',
                "stops access to every value written after it. Values they could already read stay readable to them: an FHE access grant can't be taken back.",
              ],
              ['Limit', 'up to 3 auditors per trader.'],
            ]}
          />
        </section>

        <section>
          <h2 className="label">Your auditors</h2>
          {account && chainId === chain.id ? (
            <>
              {!auditors ? (
                <p className="muted">Loading…</p>
              ) : auditors.length === 0 ? (
                <p className="muted">None.</p>
              ) : (
                <ul className="auditors">
                  {auditors.map((a) => (
                    <li key={a}>
                      <a className="mono" href={addressUrl(a)}>
                        {a}
                      </a>
                      <button
                        className="secondary"
                        onClick={() => revoke(a)}
                        disabled={act.busy}
                        aria-label={`Revoke ${short(a)}`}
                      >
                        Revoke
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              <label htmlFor="auditor">Auditor address</label>
              <input
                id="auditor"
                className="mono"
                placeholder="0x…"
                autoComplete="off"
                spellCheck={false}
                value={input}
                onChange={(e) => setInput(e.target.value)}
              />
              <button className="btn arrow" onClick={grant} disabled={act.busy || (auditors?.length ?? 0) >= 3}>
                Grant
              </button>
              <Status s={act} />
              <p className="small muted">The vault is {short(VAULT)}. The list of your auditors is public.</p>
            </>
          ) : (
            <p>Connect your wallet on BSC testnet (button at the top) to manage auditors.</p>
          )}
        </section>
      </div>
    </main>
  );
}
