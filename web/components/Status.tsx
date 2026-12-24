import Link from 'next/link';

import { txUrl } from '@/lib/config';

import type { ActionState } from './useAction';

/** Always on the page, even when empty, so that screen readers announce what appears in it. */
export function Status({ s }: { s: ActionState }) {
  const kind = s.notReady ? 'wait' : s.error ? 'err' : s.busy ? 'busy' : 'ok';
  return (
    <div aria-live="polite">
      {(s.status || s.error || s.txs.length > 0) && (
        <div className={`status ${kind}`}>
          <b>{{ wait: 'Not ready yet', err: 'Error', busy: 'Working', ok: 'Done' }[kind]}</b>
          <span>{s.error || s.status}</span>
          {s.notReady && <Link href="/#recorded-order">See a recorded order, already decrypted</Link>}
          {s.txs.length > 0 && (
            <span className="txs">
              {s.txs.map((t) => (
                <a key={t.hash} href={txUrl(t.hash)} target="_blank" rel="noreferrer">
                  {t.label}
                </a>
              ))}
            </span>
          )}
        </div>
      )}
    </div>
  );
}
