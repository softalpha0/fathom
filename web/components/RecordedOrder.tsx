'use client';

// "See a real order, no wallet needed": one settled testnet batch, step by step. Everything here is a recording
// (evidence/data/recorded-order.json, checked against the chain by pnpm verify); nothing is read live.
import { type KeyboardEvent, type ReactNode, useRef, useState } from 'react';

import recorded from '@/generated/recorded-order.json';
import { REPO_URL, short, txUrl } from '@/lib/config';
import { utc } from '@/lib/readable';

import { Cipher } from './Cipher';
import { Facts } from './Facts';

const [alice, bob] = recorded.orders;
const { settle, base, quote } = recorded;

const handle = (h: string) => <Cipher handle={h} />;

type Rows = readonly (readonly [string, ReactNode])[];
interface Step {
  name: string;
  title: string;
  owner: string;
  ownerTitle: string;
  when?: string;
  links: { href: string; text: string }[];
  publicSide: Rows;
  ownerSide: Rows;
  note: string;
}
const steps: Step[] = [
  {
    name: 'Order',
    title: 'Alice places a buy order',
    owner: 'Alice',
    ownerTitle: 'Her own size and limit',
    when: alice.time,
    links: [{ href: txUrl(alice.tx), text: 'Order transaction' }],
    publicSide: [
      ['Trader', short(alice.trader)],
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
    owner: 'Bob',
    ownerTitle: 'His own size and limit',
    when: bob.time,
    links: [{ href: txUrl(bob.tx), text: 'Order transaction' }],
    publicSide: [
      ['Trader', short(bob.trader)],
      ['Side', bob.public.side],
      ['Size', handle(bob.public.calldataSize)],
      ['Limit', handle(bob.public.calldataLimit)],
    ],
    ownerSide: [
      ['Side', bob.public.side],
      ['Size', `${bob.decrypted.size} ${base}`],
      ['Limit', `accept at least $${bob.decrypted.limitPrice} per BNB`],
    ],
    note: 'Bob sells less than Alice wants. Nobody can read that from the orders. The two addresses are public, so in a batch this small both know who they trade with.',
  },
  {
    name: 'Settle',
    title: 'The batch closes and settles',
    owner: 'Alice',
    ownerTitle: 'One price for every order',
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
    owner: 'Alice',
    ownerTitle: 'Her fill, and what it cost',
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
  const [said, setSaid] = useState(''); // Back and Next keep the focus, so a screen reader is told the new step
  const tabs = useRef<(HTMLButtonElement | null)[]>([]);
  const last = steps.length - 1;
  const go = (to: number) => {
    setAt(to);
    setSaid(`Step ${to + 1} of ${steps.length}: ${steps[to].title}`);
  };
  const onKey = (e: KeyboardEvent) => {
    const to = { ArrowRight: at === last ? 0 : at + 1, ArrowLeft: at === 0 ? last : at - 1, Home: 0, End: last }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    setAt(to);
    tabs.current[to]?.focus();
  };
  return (
    <section id="recorded-order">
      <div className="wrap">
        <div className="head">
          <span className="label">Recorded, {utc(settle.time).split(',')[0]}</span>
          <div>
            <h2>See a real order, no wallet needed</h2>
            <p className="muted">
              Batch {recorded.batch} on BSC testnet, {utc(settle.time)}. Test tokens, no value. This is a recording, not
              a live view. Both wallets are our own test wallets, which is why we can show the decrypted side.
            </p>
          </div>
        </div>
        <div className="tabs" role="tablist" aria-label="Steps of the recorded order" onKeyDown={onKey}>
          {steps.map((s, i) => (
            <button
              key={s.name}
              ref={(el) => {
                tabs.current[i] = el;
              }}
              id={`step-${i}`}
              role="tab"
              aria-selected={i === at}
              aria-controls={`step-panel-${i}`}
              tabIndex={i === at ? 0 : -1}
              onClick={() => setAt(i)}
            >
              {i + 1}. {s.name}
            </button>
          ))}
        </div>
        {/* All four are in the page, one on top of the other, so that changing step does not move the page. */}
        <div className="steps">
          {steps.map((s, i) => (
            <div
              key={s.name}
              id={`step-panel-${i}`}
              role="tabpanel"
              aria-labelledby={`step-${i}`}
              data-at={i === at ? 'here' : i < at ? 'before' : 'after'}
            >
              <div className="two">
                <div className="public">
                  <span className="label">What the public sees</span>
                  <h3>{s.title}</h3>
                  <Facts rows={s.publicSide} />
                </div>
                <div className="owner">
                  <span className="label">What {s.owner} sees</span>
                  <h3>{s.ownerTitle}</h3>
                  <Facts rows={s.ownerSide} />
                </div>
              </div>
              <p className="step-note">{s.note}</p>
              <p className="small muted">
                {s.links.map((l, j) => (
                  <span key={l.href}>
                    {j > 0 && ' · '}
                    <a href={l.href}>{l.text}</a>
                  </span>
                ))}
                {s.when && ` · ${utc(s.when)}`}
              </p>
            </div>
          ))}
        </div>
        <p className="sr" role="status">
          {said}
        </p>
        <div className="step-nav">
          <button className="secondary" disabled={at === 0} onClick={() => go(at - 1)}>
            Back
          </button>
          <button disabled={at === last} onClick={() => go(at + 1)}>
            Next step
          </button>
        </div>
      </div>
    </section>
  );
}
