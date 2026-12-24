'use client';

// The first thing on the page: one real order, as everyone sees it and as its owner sees it. The values are the
// recorded ones (evidence/data/recorded-order.json, checked against the chain by pnpm verify).
import { useState } from 'react';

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
  return (
    <div className="win">
      <div className="bar">
        <span className="label">Order {order.id}, recorded</span>
        <div className="switch" role="group" aria-label="Whose view">
          <button aria-pressed={!owner} onClick={() => setOwner(false)}>
            Public sees
          </button>
          <button aria-pressed={owner} onClick={() => setOwner(true)}>
            {order.who} sees
          </button>
        </div>
      </div>
      <dl aria-live="polite">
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
        {facts.map((f) => (
          <div key={f.name}>
            <dt>{f.name}</dt>
            <dd>{owner ? <b>{f.value}</b> : <Cipher handle={f.handle} />}</dd>
          </div>
        ))}
      </dl>
      <p className="foot">
        BSC testnet, {utc(order.time)}. Test tokens, no value. {order.who} is our own test wallet.{' '}
        <a href={txUrl(order.tx)}>Transaction</a>
      </p>
    </div>
  );
}
