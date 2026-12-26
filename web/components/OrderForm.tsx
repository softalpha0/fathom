'use client';

import { useEffect, useRef, useState } from 'react';

import { publicClient } from '@/lib/config';
import { midTick } from '@/lib/defaults';
import { encryptValues } from '@/lib/fhe';
import { clock, stepOf } from '@/lib/late';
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

/** An unfilled order the visitor wants to place again. Size and limit are known only if it was decrypted. */
export interface Again {
  id: bigint;
  isBuy: boolean;
  size?: string;
  limit?: bigint;
}

export function OrderForm({
  batch,
  left,
  pause,
  service,
  again,
  onPlaced,
}: {
  batch?: BatchView;
  left: bigint;
  /** Meme market only: why it takes no orders now. */
  pause?: Pause;
  /** Meme market only: will its service take the other side? */
  service?: ServiceState;
  /** Set by "Try again" on an unfilled order: fills in this form. It sends nothing. */
  again?: Again;
  /** Called with the new order's id (undefined if its receipt could not be read again). */
  onPlaced: (id?: bigint) => void;
}) {
  const { account, write, sdk } = useWallet();
  const v = useVenue();
  const { market: MARKET, marketAbi, tokens: TOKENS, minSize: MIN_SIZE, amount } = v;
  const [isBuy, setIsBuy] = useState(v.defaults.order.isBuy);
  const [size, setSize] = useState(v.defaults.order.size);
  const [limit, setLimit] = useState<bigint>(); // a price, not a step: the next batch can have other steps
  const act = useAction();

  const ladder = batch?.ladder;
  const mid = ladder ? midTick(ladder.numTicks) : 0;
  const chosen = stepOf(ladder?.prices, limit) ?? mid;
  const limitGone = !!ladder && limit !== undefined && ladder.prices[chosen] !== limit;

  // Too late for the other side to answer in this batch? Then waiting is the main button, and nothing is sent by itself.
  const late = !!batch && left < v.other.lateUnder;
  const offerWait = late && !act.busy;
  const [waitedIn, setWaitedIn] = useState<bigint>(); // the batch in which the visitor pressed "Wait"
  const waiting = batch !== undefined && waitedIn === batch.id;
  const waitOver = batch !== undefined && waitedIn !== undefined && waitedIn < batch.id;
  const [held, setHeld] = useState(false); // a tap meant for "Wait" must not land on "Place" as the batch opens
  useEffect(() => {
    if (late) return setHeld(true);
    const t = setTimeout(() => setHeld(false), 1500);
    return () => clearTimeout(t);
  }, [late]);

  // Already in this batch on this side: a second order would be refused, and the warning is not about the first.
  const slot = (id?: bigint) => `${account} ${id} ${isBuy}`;
  const [inBatch, setInBatch] = useState<string>();
  const batchId = batch?.id;
  const already = inBatch === slot(batchId);
  useEffect(() => {
    if (!late || act.busy || !account || batchId === undefined) return;
    void publicClient
      .readContract({ address: MARKET, abi: marketAbi, functionName: 'hasOrdered', args: [batchId, account, isBuy] })
      .then((yes) => yes && setInBatch(`${account} ${batchId} ${isBuy}`))
      .catch(() => undefined); // not known: the page then shows the usual warning
  }, [late, act.busy, account, batchId, isBuy, MARKET, marketAbi]);

  const form = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!again) return;
    setIsBuy(again.isBuy);
    if (again.size !== undefined) setSize(again.size);
    if (again.limit !== undefined) setLimit(again.limit);
    form.current?.scrollIntoView({ block: 'start' });
    form.current?.focus({ preventScroll: true });
  }, [again]);

  let sizeUnits: bigint | undefined;
  try {
    sizeUnits = v.parse('base', size);
  } catch {
    sizeUnits = undefined;
  }
  const top = ladder?.prices.at(-1);

  const place = () => {
    setWaitedIn(undefined);
    return act.run(async (step, tx) => {
      if (!account) throw new Error('Connect your wallet first.');
      if (!ladder) throw new Error(batch?.ladderError ?? 'No price ladder for this batch yet.');
      const units = v.parse('base', size);
      if (units < MIN_SIZE) throw new Error(`The smallest order is ${amount('base', MIN_SIZE)} ${TOKENS.base.symbol}.`);
      const taken = (await publicClient.readContract({
        address: MARKET,
        abi: marketAbi,
        functionName: 'hasOrdered',
        args: [batch!.id, account, isBuy],
      })) as boolean;
      if (taken)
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
      setInBatch(slot(fresh.id));
      // The order is on chain either way: failing to look up its id must not look like a failed order.
      const id = await orderIdOf(hash, v).catch(() => undefined);
      onPlaced(id);
      return id === undefined
        ? 'Order placed. Open it under "My orders" to compare what the public sees with what you see.'
        : `Order ${id} placed. It is open under "My orders": compare what the public sees with what you see.`;
    });
  };

  if (pause)
    return (
      <section ref={form} tabIndex={-1}>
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
    <section ref={form} tabIndex={-1}>
      <h2 className="label">Place an order</h2>
      {again && !act.busy && (
        <p className="small" role="status">
          <b>Trying order {again.id.toString()} again.</b>{' '}
          {again.size === undefined
            ? 'Its size and price are private, and this page has not decrypted them: check them below, then place it.'
            : 'Check the size and price below, then place it.'}
        </p>
      )}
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
          <select id="limit" value={chosen} onChange={(e) => setLimit(ladder.prices[Number(e.target.value)])}>
            {ladder.prices.map((p, i) => (
              <option key={i} value={i}>
                {v.price(p)}
                {i === mid ? (v.creator ? ' (near current)' : ' (near the current price)') : ''}
              </option>
            ))}
          </select>
          {limitGone && (
            <p className="small" role="status">
              <b>{v.price(limit)} is not on this batch&apos;s price ladder.</b> We chose the price near the current one:
              check it before you place the order.
            </p>
          )}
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
      {offerWait ? (
        <>
          <p className="status plain" role="status">
            {already ? (
              <>
                <b>Your {isBuy ? 'buy' : 'sell'} is in this batch.</b> A batch takes one {isBuy ? 'buy' : 'sell'} from
                each wallet, so another one has to wait for the next batch.
              </>
            ) : (
              <>
                <b>This batch closes soon.</b> The {v.other.name} may not have time to take the other side of your
                order, and then it would not fill.
              </>
            )}
            {waiting && ' We will not place it for you: press the button when the next batch opens.'}
          </p>
          <div className="stack wait">
            <button
              key="wait"
              className="btn wide"
              onClick={() => setWaitedIn(batch.id)}
              aria-label="Wait for the next batch"
              aria-pressed={waiting}
            >
              <span>{waiting ? 'Waiting for the next batch' : 'Wait for the next batch'}</span>
              <span aria-hidden="true">{clock(left)}</span>
            </button>
            {!already && (
              <>
                <button key="anyway" className="link" onClick={place} disabled={!account || !ladder}>
                  Place it now anyway
                </button>
                <p className="small muted">Another trader could still fill it.</p>
              </>
            )}
          </div>
        </>
      ) : (
        <>
          {waitOver && !act.busy && (
            <p className="status plain" role="status">
              <b>Batch {batch.id.toString()} is open.</b> You can place your order now.
            </p>
          )}
          <button
            key="place"
            className="btn arrow wide"
            onClick={place}
            disabled={act.busy || held || !account || !ladder}
          >
            {act.busy
              ? 'Working…'
              : !account
                ? 'Connect your wallet to trade'
                : `Place encrypted ${isBuy ? 'buy' : 'sell'}`}
          </button>
        </>
      )}
      <Status s={act} />
      <p className="small muted">
        Size and price are encrypted in your browser; the side (buy or sell) is public. Nothing deposited yet? Get test
        tokens under <a href="#balance">Your encrypted balance</a>.
      </p>
    </section>
  );
}
