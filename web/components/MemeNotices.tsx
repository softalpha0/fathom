'use client';

// The meme market's two warnings: it is paused, or nobody may be on the other side.
import { useEffect, useState } from 'react';

import meme from '@/generated/meme.json';
import { addressUrl, REPO_URL } from '@/lib/config';
import type { Pause } from '@/lib/meme-rules';
import { MEME_STATUS_URL, serviceStateOf, type ServiceState } from '@/lib/meme-status';

export function PauseNotice({ pause, trader = false }: { pause: Pause; trader?: boolean }) {
  return (
    <div className="status err" role="status">
      <b>The market is paused</b>
      <span>{pause.why}</span>
      <span>{pause.next}</span>
      {trader && <span>You can still cancel an order and withdraw your balance.</span>}
      <a href={addressUrl(meme.feed)}>The price contract</a>
    </div>
  );
}

const SERVICE = {
  online: [
    'online',
    'It answers an order with one order on the other side, settles closed batches and keeps the price going.',
  ],
  starting: ['starting', 'It is starting up, which can take a few minutes. Until then nobody may take the other side.'],
  'out-of-gas': [
    'out of gas',
    'It only keeps the price going now. Nobody may take the other side of your order: it fills only if another trader joins the batch.',
  ],
  offline: [
    'offline',
    'Nobody may take the other side of your order: it fills only if another trader joins the batch. If nobody does, your funds come back when the batch settles, and you can press "Settle batch" yourself. The market also pauses when nobody records the price for an hour.',
  ],
  unknown: ['status unknown', 'We could not check it. Nobody may take the other side of your order.'],
} as const;

/** No address yet means that the service does not run. */
export function useService() {
  const [state, setState] = useState<ServiceState | undefined>(MEME_STATUS_URL ? undefined : 'offline');
  useEffect(() => {
    if (!MEME_STATUS_URL) return;
    let live = true;
    const load = async () => {
      const report: unknown = await fetch(MEME_STATUS_URL, { signal: AbortSignal.timeout(15_000), cache: 'no-store' })
        .then((r) => (r.ok ? r.json() : undefined))
        .catch(() => undefined);
      if (live) setState(serviceStateOf(report));
    };
    void load();
    const poll = setInterval(() => void load(), 30_000);
    return () => {
      live = false;
      clearInterval(poll);
    };
  }, []);
  return state;
}

export const ServiceTag = ({ state, name = '' }: { state?: ServiceState; name?: string }) => (
  <span className={`tag ${state === 'online' ? 'live' : state ? 'sim' : ''}`}>
    {name}
    {state ? SERVICE[state][0] : 'checking…'}
  </span>
);

export function ServiceStatus({ state }: { state?: ServiceState }) {
  return (
    <section aria-live="polite">
      <h3 className="label">Market service</h3>
      <p>
        <ServiceTag state={state} />
      </p>
      {state && <p className="small">{SERVICE[state][1]}</p>}
      <p className="small muted">
        It is an ordinary trader with its own wallet and no special rights: it can&apos;t read your size or limit.{' '}
        <a href={`${REPO_URL}/blob/main/docs/MEME_SERVICE.md`}>How it works</a>.
      </p>
    </section>
  );
}
