'use client';

import { useState } from 'react';

import { publicClient } from '@/lib/config';
import { midTick } from '@/lib/defaults';
import { encryptValues } from '@/lib/fhe';
import { type BatchView, orderIdOf, readBatch, readMemePrice } from '@/lib/market';
import { type Pause, PER_SIDE } from '@/lib/meme-rules';
import type { ServiceState } from '@/lib/meme-status';
import { useVenue } from '@/lib/venue';
import { useWallet } from '@/lib/wallet';

import { PauseNotice } from './MemeNotices';
import { Status } from './Status';
import { useAction } from './useAction';

/** An amount in millionths of a dollar, to the cent. */
const dollars = (millionths: bigint) => (Number(millionths) / 1e6).toFixed(2);

export function OrderForm({
  batch,
  left,
  pause,
  service,
  onPlaced,
}: {
  batch?: BatchView;
  left: bigint;
  /** Meme market only: why it takes no orders now. */
  pause?: Pause;
  /** Meme market only: will its service take the other side? */
  service?: ServiceState;
  /** Called with the new order's id (undefined if its receipt could not be read again). */
  onPlaced: (id?: bigint) => void;
}) {
  const { account, write, sdk } = useWallet();
  const v = useVenue();
  const { market: MARKET, marketAbi, tokens: TOKENS, minSize: MIN_SIZE, amount } = v;
  const [isBuy, setIsBuy] = useState(v.defaults.order.isBuy);
  const [size, setSize] = useState(v.defaults.order.size);
  const [tick, setTick] = useState<number>();
  const act = useAction();

  const ladder = batch?.ladder;
  const mid = ladder ? midTick(ladder.numTicks) : 0;
  const chosen = tick ?? mid;
  let sizeUnits: bigint | undefined;
  try {
    sizeUnits = v.parse('base', size);
  } catch {
    sizeUnits = undefined;
  }
  const top = ladder?.prices.at(-1);

  const place = () =>
    act.run(async (step, tx) => {
      if (!account) throw new Error('Connect your wallet first.');
      if (!ladder) throw new Error(batch?.ladderError ?? 'No price ladder for this batch yet.');
      const units = v.parse('base', size);
      if (units < MIN_SIZE) throw new Error(`The smallest order is ${amount('base', MIN_SIZE)} ${TOKENS.base.symbol}.`);
      const already = (await publicClient.readContract({
        address: MARKET,
        abi: marketAbi,
        functionName: 'hasOrdered',
        args: [batch!.id, account, isBuy],
      })) as boolean;
      if (already)
        throw new Error(`You already have a ${isBuy ? 'buy' : 'sell'} order in this batch. One per side per batch.`);
      // The limit is sent as a tick index. If a new batch opened since the page loaded, its ladder can differ:
      // map the chosen dollar price onto the ladder the order will actually use.
      const price = ladder.prices[chosen];
      const fresh = await readBatch(undefined, v);
      // Meme market: nothing is signed if the order would be refused, or could not settle.
      const checkOpen = async (b: BatchView) => {
        const now = (await readMemePrice(v, b)).pause;
        if (now) throw new Error(`The market is paused, so nothing was sent. ${now.why} ${now.next}`);
        if ((isBuy ? b.buys : b.sells).length >= PER_SIDE)
          throw new Error(`This batch already has ${PER_SIDE} ${isBuy ? 'buy' : 'sell'} orders. Try the next one.`);
      };
      if (v.creator) await checkOpen(fresh);
      const index = fresh.ladder?.prices.indexOf(price) ?? -1;
      if (index < 0)
        throw new Error(`A new batch opened and ${v.price(price)} is not on its price ladder. Pick a price again.`);
      step('Encrypting size and limit in your browser (this can take a few seconds)…');
      const { handles, inputProof } = await encryptValues(await sdk(), MARKET, account, [
        { value: units, type: 'euint64' },
        { value: BigInt(index), type: 'euint8' },
      ]);
      if (v.creator) {
        // The limit is a step on this batch's ladder, and the next batch has its own.
        const after = await readBatch(undefined, v);
        await checkOpen(after);
        if (after.id !== fresh.id && after.ladder?.prices[index] !== price)
          throw new Error(
            'A new batch opened while your order was being encrypted, so nothing was sent. Place it again.',
          );
      }
      step('Sending the order: only ciphertext and a proof leave your browser…');
      const hash = await write(MARKET, marketAbi, 'placeOrder', [isBuy, handles[0], handles[1], inputProof]);
      tx('placeOrder', hash);
      // The order is on chain either way: failing to look up its id must not look like a failed order.
      const id = await orderIdOf(hash, v).catch(() => undefined);
      onPlaced(id);
      return id === undefined
        ? 'Order placed. Open it under "My orders" to compare what the public sees with what you see.'
        : `Order ${id} placed. It is open under "My orders": compare what the public sees with what you see.`;
    });

  if (pause)
    return (
      <section>
        <h2 className="label">Place an order</h2>
        <div className="stack">
          <PauseNotice pause={pause} trader />
          <button className="btn wide" disabled>
            Market paused
          </button>
        </div>
        <Status s={act} />
      </section>
    );
  const mine = account?.toLowerCase() === v.creator?.toLowerCase();
  return (
    <section>
      <h2 className="label">Place an order</h2>
      {v.creator && mine && (
        <div className="status plain" role="status">
          <b>This wallet created {TOKENS.base.symbol}.</b> How much it buys or sells here becomes public when the batch
          settles. Its size and limit stay private.
        </div>
      )}
      <div className="seg" role="group" aria-label="Side">
        <button aria-pressed={isBuy} onClick={() => setIsBuy(true)}>
          Buy
        </button>
        <button aria-pressed={!isBuy} onClick={() => setIsBuy(false)}>
          Sell
        </button>
      </div>
      <label htmlFor="size">Size ({TOKENS.base.symbol})</label>
      <input id="size" inputMode="decimal" value={size} onChange={(e) => setSize(e.target.value)} />
      {v.creator && (
        <p className="small muted">
          {sizeUnits === undefined
            ? 'Enter a whole number of tokens, like 50,000,000.'
            : `${amount('base', sizeUnits)} ${TOKENS.base.symbol}${ladder ? `, about $${dollars(sizeUnits * ladder.prices[mid])}` : ''}. Orders go in steps of ${amount('base', 1n)} tokens, from ${amount('base', MIN_SIZE)}.`}
        </p>
      )}
      {ladder ? (
        <>
          <label htmlFor="limit">{isBuy ? `Pay at most (price ${v.per})` : `Sell for at least (price ${v.per})`}</label>
          <select id="limit" value={chosen} onChange={(e) => setTick(Number(e.target.value))}>
            {ladder.prices.map((p, i) => (
              <option key={i} value={i}>
                {v.price(p)}
                {i === mid ? (v.creator ? ' (near current)' : ' (near the current price)') : ''}
              </option>
            ))}
          </select>
        </>
      ) : (
        <p className={batch?.ladderError ? 'status err' : 'muted'} role="status">
          {batch?.ladderError ?? 'Loading prices…'}
        </p>
      )}
      <p className="small muted">
        {isBuy && sizeUnits !== undefined && top !== undefined
          ? `Locks up to ${amount('quote', sizeUnits * top)} ${TOKENS.quote.symbol} (size × the top price, ${v.price(top)}); whatever is not spent comes back at settlement. `
          : sizeUnits !== undefined && !(isBuy && v.creator)
            ? `Locks ${amount('base', sizeUnits)} ${TOKENS.base.symbol}. `
            : ''}
        If your balance covers less, the order shrinks to what it covers, silently: nothing on chain shows it.
      </p>
      {service && service !== 'online' && (
        <p className="small" role="status">
          <b>Nobody may take the other side.</b>{' '}
          {service === 'unknown'
            ? 'We could not check the market service, which normally does.'
            : 'The market service, which normally does, is not answering orders now.'}{' '}
          Your order fills only if another trader joins this batch.
        </p>
      )}
      {left < 30n && batch && (
        <p className="small">
          <b>This batch closes in under 30 seconds:</b> your order may land in the next one.
        </p>
      )}
      <button className="btn arrow wide" onClick={place} disabled={act.busy || !account || !ladder}>
        {act.busy
          ? 'Working…'
          : !account
            ? 'Connect your wallet to trade'
            : `Place encrypted ${isBuy ? 'buy' : 'sell'}`}
      </button>
      <Status s={act} />
      <p className="small muted">
        Size and price are encrypted in your browser; the side (buy or sell) is public. Nothing deposited yet? Get test
        tokens under <a href="#balance">Your encrypted balance</a>.
      </p>
    </section>
  );
}
