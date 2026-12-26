'use client';

// The first thing on the page: one real order, as everyone sees it and as its owner sees it. The values are the
// recorded ones (evidence/data/recorded-order.json, checked against the chain by pnpm verify).
//
// The HTML is always the end state. The motion is CSS over it (globals.css, "The recorded order turns"), so there is
// none without JavaScript or when the visitor's device asks for less motion.
import { type CSSProperties, useEffect, useRef, useState } from 'react';

import recorded from '@/generated/recorded-order.json';
import { short, txUrl } from '@/lib/config';
import { utc } from '@/lib/readable';

import { Cipher } from './Cipher';

const [order] = recorded.orders;
const { side, calldataSize, calldataLimit, handles } = order.public;
const own = order.decrypted;
const facts = [
  { name: 'Size', handle: calldataSize, value: `${own.size} ${recorded.base}` },
  { name: 'Limit', handle: calldataLimit, value: `$${own.limitPrice} per BNB` },
  { name: 'Fill', handle: handles[3], value: `${own.fill} at $${recorded.settle.price}` },
];

export function HeroOrder() {
  const [owner, setOwner] = useState(false);
  const [play, setPlay] = useState<'open' | 'switch' | 'none'>('open');
  const [taps, setTaps] = useState(0); // restarts the line, and keeps screen readers quiet until the first tap
  const [seen, setSeen] = useState(false);
  const firstValue = useRef<HTMLDivElement>(null);

  // On a phone the values start below the screen: there the opening waits until they are in view.
  useEffect(() => {
    if (!firstValue.current) return;
    const watch = new IntersectionObserver(([e]) => e.isIntersecting && setSeen(true), { threshold: 1 });
    watch.observe(firstValue.current);
    return () => watch.disconnect();
  }, []);

  const look = (asOwner: boolean) => {
    setPlay(play === 'open' || asOwner === owner ? 'none' : 'switch');
    setOwner(asOwner);
    setTaps(taps + 1);
  };

  return (
    <div className="win" data-play={play} data-seen={seen || undefined}>
      <div className="bar">
        <span className="label">Order {order.id}, recorded</span>
        <div className="switch" role="group" aria-label="Whose view">
          <button aria-pressed={!owner} onClick={() => look(false)}>
            Public sees
          </button>
          <button aria-pressed={owner} onClick={() => look(true)}>
            {order.who} sees
          </button>
        </div>
      </div>
      <p className="sr" role="status">
        {taps === 0
          ? ''
          : owner
            ? `${order.who} sees: ${facts.map((f) => `${f.name.toLowerCase()} ${f.value}`).join(', ')}.`
            : 'The public sees: size, limit and fill are encrypted.'}
      </p>
      <div className="rows">
        <dl>
          <div>
            <dt>Trader</dt>
            <dd className="mono">{short(order.trader)}</dd>
          </div>
          <div>
            <dt>Side</dt>
            <dd>
              <b>{side === 'buy' ? 'Buy' : 'Sell'}</b>
            </dd>
          </div>
          {facts.map((f, i) => (
            <div key={f.name} ref={i === 0 ? firstValue : undefined} style={{ '--row': i + 2 } as CSSProperties}>
              <dt>{f.name}</dt>
              <dd className="sides">
                <b aria-hidden={!owner}>{f.value}</b>
                <div aria-hidden={owner}>
                  <Cipher handle={f.handle} />
                </div>
              </dd>
            </div>
          ))}
        </dl>
        <div key={taps} className="sweep" aria-hidden="true" onAnimationEnd={() => setPlay('none')} />
      </div>
      <p className="foot">
        BSC testnet, {utc(order.time)}. Test tokens, no value. {order.who} is our own test wallet.{' '}
        <a href={txUrl(order.tx)}>Transaction</a>
        <span className="motion-note"> · The motion is an illustration, not the speed of encryption.</span>
      </p>
    </div>
  );
}
