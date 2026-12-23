import { txUrl } from '@/lib/config';

import type { ActionState } from './useAction';

export function Status({ s }: { s: ActionState }) {
  if (!s.status && !s.error && s.txs.length === 0) return null;
  return (
    <div className={`status ${s.error ? 'err' : !s.busy && s.status ? 'ok' : ''}`}>
      {s.error || s.status}
      {s.txs.length > 0 && (
        <div className="small" style={{ marginTop: 4 }}>
          {s.txs.map((t) => (
            <span key={t.hash} style={{ marginRight: 10 }}>
              <a href={txUrl(t.hash)} target="_blank" rel="noreferrer">
                {t.label}
              </a>
            </span>
          ))}
        </div>
      )}
    </div>
  );
}
