'use client';

// "See a real order, no wallet needed": one settled testnet batch, step by step. Everything here is a recording
// (evidence/data/recorded-order.json, checked against the chain by pnpm verify); nothing is read live.
import { useState, type ReactNode } from 'react';

import recorded from '@/generated/recorded-order.json';
import { REPO_URL, short, txUrl } from '@/lib/config';
import { utc } from '@/lib/readable';

const [alice, bob] = recorded.orders;
const { settle, base, quote } = recorded;

const handle = (h: string) => (
  <span className="mono" title={h}>
    {short(h)}
  </span>
);

const steps = [
  {
    name: 'Order',
    title: 'Alice places a buy order',
    when: alice.time,
    links: [{ href: txUrl(alice.tx), text: 'Order transaction' }],
    publicSide: [
      ['Side', alice.public.side],
      ['Size', handle(alice.public.calldataSize)],
      ['Limit', handle(alice.public.calldataLimit)],
    ],
    ownerSide: [
      ['Side', alice.public.side],
      ['Size', `${alice.decrypted.size} ${base}`],
      ['Limit', `pay at most $${alice.decrypted.limitPrice} per BNB`],
    ],
    note: 'Size and limit were encrypted before the transaction was sent, so there is no number in it for a bot to act on.',
  },
  {
    name: 'Match',
    title: 'Bob places a sell order in the same batch',
    when: bob.time,
    links: [{ href: txUrl(bob.tx), text: 'Order transaction' }],
    publicSide: [
      ['Side', bob.public.side],
      ['Size', handle(bob.public.calldataSize)],
      ['Limit', handle(bob.public.calldataLimit)],
    ],
    ownerSide: [
      ['Side', bob.public.side],
      ['Size', `${bob.decrypted.size} ${base}`],
      ['Limit', `accept at least $${bob.decrypted.limitPrice} per BNB`],
    ],
    note: 'Bob sells less than Alice wants. Neither of them can see that, and neither can anyone else.',
  },
  {
    name: 'Settle',
    title: 'The batch closes and settles',
    when: settle.time,
    links: [{ href: txUrl(settle.tx), text: 'Settle transaction' }],
    publicSide: [
      ['Batch', recorded.batch],
      ['Orders', '1 buy, 1 sell'],
      ['Price', `$${settle.price} per BNB`],
      ['Volume', 'encrypted'],
    ],
    ownerSide: [
      ['Price', `$${settle.price} per BNB, the same for everyone`],
      ['Matched', 'on the encrypted values, inside the contract'],
    ],
    note: 'Anyone can settle a closed batch, once. The price comes from the Chainlink BNB/USD testnet feed, not from the orders.',
  },
  {
    name: 'Fill',
    title: 'Alice decrypts her fill',
    when: undefined,
    links: [
      { href: txUrl(settle.tx), text: 'Settle transaction (writes the fill)' },
      { href: `${REPO_URL}/blob/main/${recorded.record}`, text: 'Recorded values' },
    ],
    publicSide: [
      ['Fill', handle(alice.public.handles[3])],
      ['Cost', 'encrypted'],
    ],
    ownerSide: [
      ['Fill', `${alice.decrypted.fill} of ${alice.decrypted.size} ${base}`],
      ['Cost', `${alice.decrypted.value} ${quote} at $${settle.price}`],
    ],
    note: 'She got what Bob had to sell; the rest of her funds were unlocked. Nobody watching learned that her order was larger than the fill.',
  },
];

export function RecordedOrder() {
  const [at, setAt] = useState(0);
  const step = steps[at];
  return (
    <section className="card" id="recorded-order">
      <h2>See a real order, no wallet needed</h2>
      <p>
        <span className="tag sim">recorded</span>
        <span className="small muted">
          Batch {recorded.batch} on BSC testnet, {utc(settle.time)}. Test tokens, no value. This is a recording, not a
          live view. Both wallets are our own test wallets, which is why we can show the decrypted side.
        </span>
      </p>
      <div className="seg" role="group" aria-label="Steps">
        {steps.map((s, i) => (
          <button key={s.name} className={i === at ? 'on' : ''} aria-pressed={i === at} onClick={() => setAt(i)}>
            {i + 1}. {s.name}
          </button>
        ))}
      </div>
      <div aria-live="polite">
        <h3 className="step-title">{step.title}</h3>
        <div className="grid2">
          <div className="card pub">
            <h3>What the public sees</h3>
            <dl className="kv">
              {step.publicSide.map(([k, v]) => (
                <Row key={String(k)} k={k} v={v} />
              ))}
            </dl>
          </div>
          <div className="card you">
            <h3>{at === 1 ? 'What Bob sees' : 'What Alice sees'}</h3>
            <dl className="kv">
              {step.ownerSide.map(([k, v]) => (
                <Row key={String(k)} k={k} v={v} />
              ))}
            </dl>
          </div>
        </div>
        <p>{step.note}</p>
        <p className="small">
          {step.links.map((l, i) => (
            <span key={l.href}>
              {i > 0 && ' · '}
              <a href={l.href}>{l.text}</a>
            </span>
          ))}
          {step.when && <span className="muted"> · {utc(step.when)}</span>}
        </p>
      </div>
      <div className="step-nav">
        <button className="secondary" disabled={at === 0} onClick={() => setAt(at - 1)}>
          Back
        </button>
        <button disabled={at === steps.length - 1} onClick={() => setAt(at + 1)}>
          Next step
        </button>
      </div>
    </section>
  );
}

function Row({ k, v }: { k: ReactNode; v: ReactNode }) {
  return (
    <>
      <dt>{k}</dt>
      <dd>{v}</dd>
    </>
  );
}
