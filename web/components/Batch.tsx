'use client';

// The open batch: countdown, order counts per side (all anyone can see), the price ladder in dollars, the feed price,
// and a "Settle batch" button for closed batches. Anyone can settle; it runs once per batch.
import { useCallback, useEffect, useState } from 'react';

import { MARKET, marketAbi } from '@/lib/config';
import { type BatchView, type Feed, type Ladder, readBatch, readFeed, unsettledBatches } from '@/lib/market';
import { useWallet } from '@/lib/wallet';

import { Status } from './Status';
import { useAction } from './useAction';

export function useBatch(refreshKey: number) {
  const [batch, setBatch] = useState<BatchView>();
  const [feed, setFeed] = useState<Feed>();
  const [unsettled, setUnsettled] = useState<bigint[]>([]);
  const [offset, setOffset] = useState(0n); // chain time minus local time, in seconds
  const [tick, setTick] = useState(0);

  const load = useCallback(async () => {
    const [b, f] = await Promise.all([readBatch(), readFeed()]);
    setBatch(b);
    setFeed(f);
    setOffset(b.now - BigInt(Math.floor(Date.now() / 1000)));
    setUnsettled(await unsettledBatches(b.id));
  }, []);

  useEffect(() => {
    void load();
    const poll = setInterval(() => void load(), 15_000);
    const clock = setInterval(() => setTick((t) => t + 1), 1000);
    return () => {
      clearInterval(poll);
      clearInterval(clock);
    };
  }, [load, refreshKey]);

  const now = BigInt(Math.floor(Date.now() / 1000)) + offset;
  const left = batch ? batch.closesAt - now : 0n;
  useEffect(() => {
    // Reload as soon as the batch closes.
    if (batch && left < 0n) void load();
  }, [batch, left, load, tick]);
  return { batch, feed, unsettled, left: left < 0n ? 0n : left, reload: load };
}

/** The tick the batch would settle at now: the feed price rounded like FathomMarket.referenceTick. */
function feedTick({ basePrice, tickSize, numTicks }: Ladder, answer: bigint): number | undefined {
  const [low, step] = [basePrice * 10n ** 8n, tickSize * 10n ** 8n];
  if (answer < low || answer > low + BigInt(numTicks - 1) * step) return undefined;
  return Number((answer - low + step / 2n) / step);
}

export function BatchPanel({ state, onChange }: { state: ReturnType<typeof useBatch>; onChange: () => void }) {
  const { account, write } = useWallet();
  const act = useAction();
  const { batch, feed, unsettled, left } = state;
  if (!batch)
    return (
      <section>
        <span className="label">Batch</span>
        <p className="muted">Loading the market…</p>
      </section>
    );

  const settle = (id: bigint) =>
    act.run(async (step, tx) => {
      step(`Settling batch ${id}…`);
      tx(`settle ${id}`, await write(MARKET, marketAbi, 'settle', [id]));
      await state.reload();
      onChange();
      return `Batch ${id} settled. Every order in it filled at one price, or got its funds back.`;
    });

  const feedAge = feed ? Number(BigInt(Math.floor(Date.now() / 1000)) - feed.updatedAt) : 0;
  const at = batch.ladder && feed ? feedTick(batch.ladder, feed.answer) : undefined;
  return (
    <>
      <section>
        <h2 className="label">Batch {batch.id.toString()} closes in</h2>
        <p className="clock" role="timer">
          {Math.floor(Number(left) / 60)}:{String(Number(left) % 60).padStart(2, '0')}
        </p>
        <p className="small muted">
          {batch.buys.length} buy, {batch.sells.length} sell (of 6 per side). Sizes and limits are encrypted; the count
          is all anyone sees. A batch closes every 5 minutes.
        </p>
      </section>
      <section className="d-ladder">
        <h3 className="label">Price ladder</h3>
        {batch.ladder ? (
          <ol className="ladder">
            {batch.ladder.prices
              .map((p, i) => (
                <li key={i} className={i === at ? 'on' : undefined}>
                  ${p.toString()}
                  {i === at && <span>feed price</span>}
                </li>
              ))
              .reverse()}
          </ol>
        ) : (
          <p className="status err">{batch.ladderError ?? '…'}</p>
        )}
        <p className="small muted">
          Chainlink BNB/USD, BSC testnet: <b>{feed ? `$${(Number(feed.answer) / 1e8).toFixed(2)}` : '…'}</b>
          {feed && `, updated ${Math.round(feedAge / 60)} min ago`}.
          {batch.ladder && feed && at === undefined && ' That is outside this ladder: a batch settles only inside it.'}
        </p>
        <details className="more small muted">
          <summary>How the price is set</summary>
          <p>
            When the batch closes, everyone who can trade trades at the same price: the feed price rounded to the
            ladder. Buys at or above it and sells at or below it fill, the smaller side in full, the larger side in
            order of arrival.
          </p>
        </details>
      </section>
      <section>
        <h3 className="label">Closed batches waiting to settle</h3>
        {unsettled.length === 0 ? (
          <p className="small muted">None. The demo bot settles closed batches when it is running; anyone can.</p>
        ) : (
          <div className="stack">
            {unsettled.map((id) => (
              <button
                key={id.toString()}
                className="secondary"
                onClick={() => settle(id)}
                disabled={!account || act.busy}
              >
                Settle batch {id.toString()}
              </button>
            ))}
            {!account && <p className="small muted">Connect a wallet to settle.</p>}
          </div>
        )}
        <Status s={act} />
      </section>
    </>
  );
}
