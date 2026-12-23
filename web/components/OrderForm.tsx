'use client';

import { useState } from 'react';

import { fmt, MARKET, marketAbi, parseAmount, publicClient, TOKENS } from '@/lib/config';
import { DEFAULT_ORDER, midTick } from '@/lib/defaults';
import { encryptValues } from '@/lib/fhe';
import { type BatchView, orderIdOf, readBatch } from '@/lib/market';
import { useWallet } from '@/lib/wallet';

import { Status } from './Status';
import { useAction } from './useAction';

const MIN_SIZE = 1000n; // FathomMarket.MIN_SIZE: 0.001 cWBNBMock; below it the order counts as 0

export function OrderForm({
  batch,
  left,
  onPlaced,
}: {
  batch?: BatchView;
  left: bigint;
  /** Called with the new order's id (undefined if its receipt could not be read again). */
  onPlaced: (id?: bigint) => void;
}) {
  const { account, write, sdk } = useWallet();
  const [isBuy, setIsBuy] = useState(DEFAULT_ORDER.isBuy);
  const [size, setSize] = useState(DEFAULT_ORDER.size);
  const [tick, setTick] = useState<number>();
  const act = useAction();

  const ladder = batch?.ladder;
  const mid = ladder ? midTick(ladder.numTicks) : 0;
  const chosen = tick ?? mid;
  let sizeUnits: bigint | undefined;
  try {
    sizeUnits = parseAmount(size);
  } catch {
    sizeUnits = undefined;
  }
  const top = ladder?.prices.at(-1);

  const place = () =>
    act.run(async (step, tx) => {
      if (!account) throw new Error('Connect your wallet first.');
      if (!ladder) throw new Error(batch?.ladderError ?? 'No price ladder for this batch yet.');
      const units = parseAmount(size);
      if (units < MIN_SIZE) throw new Error(`The smallest order is ${fmt(MIN_SIZE)} ${TOKENS.base.symbol}.`);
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
      const fresh = await readBatch();
      const index = fresh.ladder?.prices.indexOf(price) ?? -1;
      if (index < 0)
        throw new Error(`A new batch opened and $${price} is not on its price ladder. Pick a price again.`);
      step('Encrypting size and limit in your browser (this can take a few seconds)…');
      const { handles, inputProof } = await encryptValues(await sdk(), MARKET, account, [
        { value: units, type: 'euint64' },
        { value: BigInt(index), type: 'euint8' },
      ]);
      step('Sending the order: only ciphertext and a proof leave your browser…');
      const hash = await write(MARKET, marketAbi, 'placeOrder', [isBuy, handles[0], handles[1], inputProof]);
      tx('placeOrder', hash);
      // The order is on chain either way: failing to look up its id must not look like a failed order.
      const id = await orderIdOf(hash).catch(() => undefined);
      onPlaced(id);
      return id === undefined
        ? 'Order placed. Open it under "My orders" to compare what the public sees with what you see.'
        : `Order ${id} placed. It is open under "My orders": compare what the public sees with what you see.`;
    });

  return (
    <section>
      <h2 className="label">Place an order</h2>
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
      {ladder ? (
        <>
          <label htmlFor="limit">{isBuy ? 'Pay at most (price per BNB)' : 'Sell for at least (price per BNB)'}</label>
          <select id="limit" value={chosen} onChange={(e) => setTick(Number(e.target.value))}>
            {ladder.prices.map((p, i) => (
              <option key={i} value={i}>
                ${p.toString()}
                {i === mid ? ' (near the current price)' : ''}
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
          ? `Locks up to ${fmt(sizeUnits * top)} ${TOKENS.quote.symbol} (size × the top price, $${top}); whatever is not spent comes back at settlement. `
          : sizeUnits !== undefined
            ? `Locks ${fmt(sizeUnits)} ${TOKENS.base.symbol}. `
            : ''}
        If your balance covers less, the order shrinks to what it covers, silently: nothing on chain shows it.
      </p>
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
