'use client';

import type { Address } from 'viem';
import { isAddress } from 'viem';
import { useCallback, useEffect, useState } from 'react';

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
    <main>
      <h1>Auditor access</h1>
      <p className="lead">
        Let an accountant, a fund admin or a regulator see your numbers, without letting them trade.
      </p>

      <section className="card">
        <h2>What an auditor can and can&apos;t do</h2>
        <ul>
          <li>
            <b>Can</b> decrypt your vault balances and your fills, from the moment you grant access.
          </li>
          <li>
            <b>Can&apos;t</b> see your order sizes, limits or locked amounts.
          </li>
          <li>
            <b>Can&apos;t</b> move anything: withdraw, place or cancel orders all act only on the caller&apos;s own
            account. Tested on BSC testnet as attack 10 (
            <a href={`${REPO_URL}/blob/main/test/attacks/10-auditor-withdraw.ts`}>test</a>,{' '}
            <a href={`${REPO_URL}/blob/main/docs/JUDGES.md`}>transactions</a>).
          </li>
          <li>
            <b>Revoking</b> stops access to every value written after it. Values they could already read stay readable
            to them: an FHE access grant can&apos;t be taken back.
          </li>
          <li>Up to 3 auditors per trader.</li>
        </ul>
      </section>

      {account && chainId === chain.id ? (
        <section className="card">
          <h2>Your auditors</h2>
          {!auditors ? (
            <p className="muted">Loading…</p>
          ) : auditors.length === 0 ? (
            <p className="muted">None.</p>
          ) : (
            <table>
              <tbody>
                {auditors.map((a) => (
                  <tr key={a}>
                    <td className="mono">
                      <a href={addressUrl(a)}>{a}</a>
                    </td>
                    <td>
                      <button className="secondary" onClick={() => revoke(a)} disabled={act.busy}>
                        Revoke
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <label>Auditor address</label>
          <div className="row">
            <input placeholder="0x…" value={input} onChange={(e) => setInput(e.target.value)} />
            <button onClick={grant} disabled={act.busy || (auditors?.length ?? 0) >= 3} style={{ flex: '0 0 auto' }}>
              Grant
            </button>
          </div>
          <Status s={act} />
          <p className="small muted">The vault is {short(VAULT)}. The list of your auditors is public.</p>
        </section>
      ) : (
        <section className="card">Connect your wallet on BSC testnet (button at the top) to manage auditors.</section>
      )}
    </main>
  );
}
