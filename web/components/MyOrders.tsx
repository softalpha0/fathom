'use client';

// My orders, and for the selected one the split view: what the public sees (left) next to what you see (right).
import type { Hex } from 'viem';
import { useCallback, useEffect, useState } from 'react';

import { addressUrl, fmt, MARKET, marketAbi, short, TOKENS } from '@/lib/config';
import { decryptHandles } from '@/lib/fhe';
import { type OrderView, readOrder, readOrdersOf } from '@/lib/market';
import { useWallet } from '@/lib/wallet';

import { Status } from './Status';
import { useAction } from './useAction';

interface Clear {
  size: bigint;
  limit: bigint;
  locked: bigint;
  fill?: bigint;
}

const status = (o: OrderView) =>
  o.cancelled ? 'cancelled' : o.batch.settled ? `settled at $${o.batch.price}` : 'waiting for the batch to settle';

export function MyOrders({ refreshKey, onChange }: { refreshKey: number; onChange: () => void }) {
  const { account, write, sdk } = useWallet();
  const [orders, setOrders] = useState<OrderView[]>();
  const [selected, setSelected] = useState<bigint>();
  const [clear, setClear] = useState<Record<string, Clear>>({});
  const reveal = useAction();
  const act = useAction();

  const load = useCallback(async () => {
    if (!account) return;
    const list = await readOrdersOf(account);
    setOrders(list);
    setSelected((s) => s ?? list[0]?.id);
  }, [account]);

  useEffect(() => {
    void load();
  }, [load, refreshKey]);

  if (!account) return null;
  const o = orders?.find((x) => x.id === selected);
  const c = o && clear[o.id.toString()];

  const decrypt = (order: OrderView) =>
    reveal.run(async (step) => {
      step('Sign the decryption request in your wallet (once per session)…');
      // Re-read the handles: settlement writes the fill and may change the lock.
      const fresh = await readOrder(order.id);
      const h = fresh.handles;
      const items: { handle: Hex; contract: typeof MARKET }[] = [h.size, h.limit, h.locked].map((handle) => ({
        handle,
        contract: MARKET,
      }));
      const settled = fresh.batch.settled && BigInt(h.fill) !== 0n;
      if (settled) items.push({ handle: h.fill, contract: MARKET });
      const out = await decryptHandles(await sdk(), items);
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
      return 'Decrypted in your browser. Nobody else saw these values.';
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
    if (p !== undefined) return `$${p}`;
    return order.isBuy ? 'above the top of the ladder (any price)' : `tick ${tick}`;
  };

  return (
    <section className="card">
      <h2>My orders</h2>
      {!orders ? (
        <p className="muted">Loading…</p>
      ) : orders.length === 0 ? (
        <p className="muted">No orders yet from this wallet.</p>
      ) : (
        <>
          <div className="row">
            <select value={selected?.toString()} onChange={(e) => setSelected(BigInt(e.target.value))}>
              {orders.map((x) => (
                <option key={x.id.toString()} value={x.id.toString()}>
                  Order {x.id.toString()}: {x.isBuy ? 'buy' : 'sell'}, batch {x.batchId.toString()}, {status(x)}
                </option>
              ))}
            </select>
          </div>
          {o && (
            <div className="grid2" style={{ marginTop: 12 }}>
              <div className="card pub" style={{ margin: 0 }}>
                <h3>What the public sees</h3>
                <dl className="kv small">
                  <dt>Trader</dt>
                  <dd className="mono">
                    <a href={addressUrl(o.trader)}>{short(o.trader)}</a>
                  </dd>
                  <dt>Side</dt>
                  <dd>{o.isBuy ? 'buy' : 'sell'}</dd>
                  <dt>Batch</dt>
                  <dd>
                    {o.batchId.toString()}, {status(o)}
                  </dd>
                  <dt>Size</dt>
                  <dd className="mono">{o.handles.size}</dd>
                  <dt>Limit</dt>
                  <dd className="mono">{o.handles.limit}</dd>
                  <dt>Locked</dt>
                  <dd className="mono">{o.handles.locked}</dd>
                  <dt>Fill</dt>
                  <dd className="mono">{BigInt(o.handles.fill) === 0n ? '(not written yet)' : o.handles.fill}</dd>
                </dl>
                <p className="small muted">
                  These are ciphertext handles: pointers to encrypted values. They are what{' '}
                  <code>orderHandles({o.id.toString()})</code> returns to anyone, and all a block explorer shows.
                </p>
              </div>
              <div className="card you" style={{ margin: 0 }}>
                <h3>What you see</h3>
                {c ? (
                  <dl className="kv small">
                    <dt>Side</dt>
                    <dd>{o.isBuy ? 'buy' : 'sell'}</dd>
                    <dt>Size</dt>
                    <dd>
                      {fmt(c.size)} {TOKENS.base.symbol}
                      {c.size === 0n && ' (0: below the minimum or not covered by your balance)'}
                    </dd>
                    <dt>Limit</dt>
                    <dd>
                      {o.isBuy ? 'pay at most ' : 'sell for at least '}
                      {limitPrice(o, c.limit)}
                    </dd>
                    <dt>Locked</dt>
                    <dd>
                      {fmt(c.locked)} {o.isBuy ? TOKENS.quote.symbol : TOKENS.base.symbol}
                    </dd>
                    <dt>Fill</dt>
                    <dd>
                      {c.fill === undefined
                        ? o.cancelled
                          ? 'none (cancelled)'
                          : 'not settled yet'
                        : `${fmt(c.fill)} ${TOKENS.base.symbol} at $${o.batch.price} = ${fmt(c.fill * o.batch.price)} ${TOKENS.quote.symbol}`}
                    </dd>
                  </dl>
                ) : (
                  <p className="small muted">Hidden until you decrypt. Only this wallet can.</p>
                )}
                <div className="row" style={{ marginTop: 8 }}>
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
          )}
        </>
      )}
    </section>
  );
}
