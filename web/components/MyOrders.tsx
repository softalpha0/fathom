'use client';

// My orders, and for the selected one the split view: what the public sees (left) next to what you see (right).
import type { Hex } from 'viem';
import { useCallback, useEffect, useState } from 'react';

import { addressUrl, short } from '@/lib/config';
import { DECRYPTING, decryptHandles } from '@/lib/fhe';
import { type OrderView, readOrder, readOrdersOf } from '@/lib/market';
import { useVenue, type Venue } from '@/lib/venue';
import { useWallet } from '@/lib/wallet';

import { Cipher } from './Cipher';
import { Facts } from './Facts';
import type { Again } from './OrderForm';
import { Status } from './Status';
import { useAction } from './useAction';

interface Clear {
  size: bigint;
  limit: bigint;
  locked: bigint;
  fill?: bigint;
}

const statusAt = (v: Venue) => (o: OrderView) =>
  o.cancelled
    ? 'cancelled'
    : o.batch.settled
      ? `settled at ${v.price(o.batch.price)}`
      : 'waiting for the batch to settle';

const isSet = (h: Hex) => BigInt(h) !== 0n;

/** What the public counts say about a match. Known before decrypting, and to everyone. */
function OtherSide({ o, closed, onAgain }: { o: OrderView; closed: boolean; onAgain: () => void }) {
  if (o.cancelled || o.batch.others > 0) return null;
  const them = o.isBuy ? 'seller' : 'buyer';
  return (
    <div className="status plain" role="status">
      {o.batch.settled ? (
        <>
          <b>Nobody was on the other side.</b> Batch {o.batchId.toString()} had no {them}, so this order did not fill
          and the funds it locked are back in your encrypted balance.
          <button className="again" onClick={onAgain}>
            Try again in the new batch
          </button>
        </>
      ) : closed ? (
        <>
          <b>Nobody was on the other side.</b> Batch {o.batchId.toString()} closed with no {them}, so this order will
          not fill. The funds it locked come back when the batch settles: anyone can press &quot;Settle batch{' '}
          {o.batchId.toString()}&quot;.
        </>
      ) : (
        <>
          <b>Nobody is on the other side yet.</b> If no {them} joins before the batch closes, this order will not fill
          and its funds come back when the batch settles.
        </>
      )}
    </div>
  );
}

export function MyOrders({
  refreshKey,
  placed,
  openBatch,
  onAgain,
  onChange,
}: {
  refreshKey: number;
  /** The order just placed on this page: it becomes the selected one. */
  placed?: bigint;
  /** The batch taking orders now: an earlier one has closed. */
  openBatch?: bigint;
  /** Fill in the order form with this unfilled order. */
  onAgain: (order: Again) => void;
  onChange: () => void;
}) {
  const { account, write, sdk } = useWallet();
  const v = useVenue();
  const { market: MARKET, marketAbi, tokens: TOKENS, amount } = v;
  const status = statusAt(v);
  const [orders, setOrders] = useState<OrderView[]>();
  const [selected, setSelected] = useState<bigint>();
  const [clear, setClear] = useState<Record<string, Clear>>({});
  const reveal = useAction();
  const act = useAction();

  const load = useCallback(async () => {
    if (!account) return;
    const list = await readOrdersOf(account, undefined, v);
    // The RPC node that answers may be a block behind the one that confirmed the order.
    if (placed !== undefined && !list.some((x) => x.id === placed)) {
      const mine = await readOrder(placed, v).catch(() => undefined);
      if (mine && mine.trader.toLowerCase() === account.toLowerCase()) list.unshift(mine);
    }
    setOrders(list);
    setSelected((s) => s ?? list[0]?.id);
  }, [account, placed, v]);

  useEffect(() => {
    if (placed !== undefined) setSelected(placed);
  }, [placed]);

  useEffect(() => {
    void load();
  }, [load, refreshKey]);

  // While the selected order waits, keep its batch up to date: someone may join the other side, or settle it.
  const o = orders?.find((x) => x.id === selected);
  const waiting = o && !o.cancelled && !o.batch.settled ? o.id : undefined;
  useEffect(() => {
    if (waiting === undefined) return;
    const poll = setInterval(() => {
      void readOrder(waiting, v)
        .then((fresh) => setOrders((list) => list?.map((x) => (x.id === fresh.id ? fresh : x))))
        .catch(() => undefined); // the next poll tries again
    }, 15_000);
    return () => clearInterval(poll);
  }, [waiting, v]);

  if (!account) return null;
  const isCreator = account.toLowerCase() === v.creator?.toLowerCase();
  const c = o && clear[o.id.toString()];

  const decrypt = (order: OrderView) =>
    reveal.run(async (step) => {
      step(DECRYPTING);
      // Re-read the handles: settlement writes the fill and may change the lock.
      const fresh = await readOrder(order.id, v);
      const h = fresh.handles;
      const items: { handle: Hex; contract: typeof MARKET }[] = [h.size, h.limit, h.locked].map((handle) => ({
        handle,
        contract: MARKET,
      }));
      const settled = fresh.batch.settled && BigInt(h.fill) !== 0n;
      if (settled) items.push({ handle: h.fill, contract: MARKET });
      const out = await decryptHandles(await sdk(), 'order', items);
      setOrders((list) => list?.map((x) => (x.id === fresh.id ? fresh : x)));
      setClear((m) => ({
        ...m,
        [fresh.id.toString()]: {
          size: out.get(h.size)!,
          limit: out.get(h.limit)!,
          locked: out.get(h.locked)!,
          fill: settled ? out.get(h.fill) : undefined,
        },
      }));
      return isCreator && settled
        ? 'Decrypted in your browser. Anyone else can decrypt the fill too: this wallet created the token.'
        : 'Decrypted in your browser. Nobody else saw these values.';
    });

  const cancel = (order: OrderView) =>
    act.run(async (step, tx) => {
      step(`Cancelling order ${order.id}…`);
      tx('cancelOrder', await write(MARKET, marketAbi, 'cancelOrder', [order.id]));
      await load();
      onChange();
      return 'Cancelled. The locked funds are back in your balance. This order still uses its slot in the batch.';
    });

  const limitPrice = (order: OrderView, tick: bigint) => {
    const p = order.ladder?.prices[Number(tick)];
    if (p !== undefined) return v.price(p);
    return order.isBuy ? 'above the top of the ladder (any price)' : `tick ${tick}`;
  };

  return (
    <section>
      <h2 className="label">My orders</h2>
      {!orders || (!o && selected !== undefined) ? (
        // A selected order that is not in the list yet: the RPC node that answered is a block behind.
        <p className="muted">Loading…</p>
      ) : !o ? (
        <p className="muted">No orders yet from this wallet.</p>
      ) : (
        <>
          <h3 aria-live="polite">
            Order {o.id.toString()}, {o.isBuy ? 'buy' : 'sell'}, {status(o)}
          </h3>
          <label htmlFor="order" className="sr">
            Show another order
          </label>
          <select id="order" value={selected?.toString()} onChange={(e) => setSelected(BigInt(e.target.value))}>
            {orders.map((x) => (
              <option key={x.id.toString()} value={x.id.toString()}>
                Order {x.id.toString()}: {x.isBuy ? 'buy' : 'sell'}, batch {x.batchId.toString()}, {status(x)}
              </option>
            ))}
          </select>
          <OtherSide
            o={o}
            closed={openBatch !== undefined && o.batchId < openBatch}
            onAgain={() =>
              onAgain({
                id: o.id,
                isBuy: o.isBuy,
                size: c && c.size > 0n ? amount('base', c.size) : undefined,
                limit: c && o.ladder?.prices[Number(c.limit)],
              })
            }
          />
          <div className="two compact">
            <div className="public">
              <h4 className="label">What the public sees</h4>
              <Facts
                rows={[
                  [
                    'Trader',
                    <a key="trader" className="mono" href={addressUrl(o.trader)}>
                      {short(o.trader)}
                    </a>,
                  ],
                  ['Side', o.isBuy ? 'buy' : 'sell'],
                  ['Batch', `${o.batchId}, ${status(o)}`],
                  ['Size', <Cipher key="size" handle={o.handles.size} />],
                  ['Limit', <Cipher key="limit" handle={o.handles.limit} />],
                  ['Locked', <Cipher key="locked" handle={o.handles.locked} />],
                  [
                    'Fill',
                    isSet(o.handles.fill) ? (
                      <Cipher
                        key="fill"
                        handle={o.handles.fill}
                        note={isCreator ? 'Public: anyone can decrypt this one.' : undefined}
                      />
                    ) : o.cancelled ? (
                      'none, order cancelled'
                    ) : (
                      '(not written yet)'
                    ),
                  ],
                ]}
              />
              <details className="more small muted">
                <summary>What are these blocks?</summary>
                <p>
                  Ciphertext handles: pointers to encrypted values. They are what{' '}
                  <code>orderHandles({o.id.toString()})</code> returns to anyone, and all a block explorer shows.
                </p>
              </details>
            </div>
            <div className="owner">
              <h4 className="label">What you see</h4>
              {c ? (
                <Facts
                  rows={[
                    ['Side', o.isBuy ? 'buy' : 'sell'],
                    [
                      'Size',
                      `${amount('base', c.size)} ${TOKENS.base.symbol}${c.size === 0n ? ' (0: below the minimum or not covered by your balance)' : ''}`,
                    ],
                    ['Limit', `${o.isBuy ? 'pay at most' : 'sell for at least'} ${limitPrice(o, c.limit)}`],
                    [
                      'Locked',
                      `${amount(o.isBuy ? 'quote' : 'base', c.locked)} ${o.isBuy ? TOKENS.quote.symbol : TOKENS.base.symbol}`,
                    ],
                    [
                      'Fill',
                      c.fill !== undefined
                        ? `${amount('base', c.fill)} ${TOKENS.base.symbol} at ${v.price(o.batch.price)}${v.creator ? ` ${v.per}` : ''} = ${amount('quote', c.fill * o.batch.price)} ${TOKENS.quote.symbol}`
                        : o.cancelled
                          ? 'none, order cancelled'
                          : o.batch.settled
                            ? 'settled, press Decrypt to see your fill'
                            : 'not settled yet',
                    ],
                  ]}
                />
              ) : (
                <p className="small muted">
                  {isCreator
                    ? 'Hidden until you decrypt. Only this wallet can, except for the fill: anyone can decrypt that after settlement.'
                    : 'Hidden until you decrypt. Only this wallet can.'}
                </p>
              )}
              {c?.fill === 0n && c.size > 0n && o.batch.others > 0 && (
                <p className="small muted">
                  There were orders on the other side, but none matched yours: the batch price was outside
                  someone&apos;s limit, or earlier orders took the volume. Your funds are back in your encrypted
                  balance.
                </p>
              )}
              <div className="stack">
                <button onClick={() => decrypt(o)} disabled={reveal.busy}>
                  {reveal.busy ? 'Decrypting…' : 'Decrypt'}
                </button>
                {!o.cancelled && !o.batch.settled && (
                  <button className="secondary" onClick={() => cancel(o)} disabled={act.busy}>
                    Cancel order
                  </button>
                )}
              </div>
              <Status s={reveal} />
              <Status s={act} />
            </div>
          </div>
        </>
      )}
    </section>
  );
}
