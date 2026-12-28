'use client';

import { useEffect, useRef, useState } from 'react';

import { type Asset, erc20Abi, publicClient } from '@/lib/config';
import { midTick } from '@/lib/defaults';
import { encryptValues } from '@/lib/fhe';
import { clock, stepOf } from '@/lib/late';
import { movedLimit, type Placed, sendAtPrice } from '@/lib/limit';
import { type BatchView, landedOrder, readBatch, readMemePrice } from '@/lib/market';
import { type Pause, PER_SIDE } from '@/lib/meme-rules';
import type { ServiceState } from '@/lib/meme-status';
import { locks, paysWith } from '@/lib/funding';
import { useVenue } from '@/lib/venue';
import { useWallet } from '@/lib/wallet';

import { PauseNotice } from './MemeNotices';
import { Status } from './Status';
import { NONE, useAction } from './useAction';
import type { Arrival, Balances } from './useBalances';
import { useDeposit } from './useDeposit';

/** An amount in millionths of a dollar, to the cent. */
const dollars = (millionths: bigint) => (Number(millionths) / 1e6).toFixed(2);

/** An unfilled order the visitor wants to place again. Size and limit are known only if it was decrypted. */
export interface Again {
  id: bigint;
  isBuy: boolean;
  size?: string;
  limit?: bigint;
  /** That order's size became 0 for lack of funds: offer the deposit first. */
  empty?: boolean;
}

/** Brings a part of the form into view, and to screen readers. */
function show(e: HTMLElement | null) {
  e?.scrollIntoView({ block: 'start' });
  e?.focus({ preventScroll: true });
}

export function OrderForm({
  batch,
  left,
  pause,
  service,
  again,
  balances,
  onChange,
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
  balances: Balances;
  /** Called after a deposit, and when the page's prices are out of date. */
  onChange: () => void;
  /** Called with the new order (undefined if its receipt could not be read again). */
  onPlaced: (order?: Placed) => void;
}) {
  const { account, guest, write, sdk } = useWallet();
  const v = useVenue();
  const { market: MARKET, marketAbi, tokens: TOKENS, minSize: MIN_SIZE, amount } = v;
  const [isBuy, setIsBuy] = useState(v.defaults.order.isBuy);
  const [size, setSize] = useState(v.defaults.order.size);
  const [limit, setLimit] = useState<bigint>(); // a price, not a step: the next batch can have other steps
  const act = useAction();
  const dep = useAction();
  const [depositOf, setDepositOf] = useState<Asset>(); // the token that `dep` is about
  const reveal = useAction();
  const deposit = useDeposit(balances);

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
  const [justOpened, setJustOpened] = useState(false); // a tap meant for "Wait" must not land on "Place" as the batch opens
  useEffect(() => {
    if (late) return setJustOpened(true);
    const t = setTimeout(() => setJustOpened(false), 1500);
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
  const start = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!again) return;
    setIsBuy(again.isBuy);
    if (again.size !== undefined) setSize(again.size);
    if (again.limit !== undefined) setLimit(again.limit);
    show(again.empty ? (start.current ?? form.current) : form.current);
  }, [again]);

  let sizeUnits: bigint | undefined;
  try {
    sizeUnits = v.parse('base', size);
  } catch {
    sizeUnits = undefined;
  }
  const top = ladder?.prices.at(-1);

  // The token this order pays with, and whether the wallet has any. An order without it would be accepted and trade 0.
  const asset = paysWith(isBuy);
  const token = TOKENS[asset];
  const side = isBuy ? 'buy' : 'sell';
  const least = locks(isBuy, MIN_SIZE, top ?? 1n);
  const funding = balances.funding(asset, least);
  const have = balances.clear(asset);
  const blocked = funding === 'never' || funding === 'short';
  const { arrival } = balances;
  const arrived = arrival?.asset === asset;
  // A decrypted order of this wallet had nothing to trade. The balance may have changed since, so this only offers.
  const offered = !!again?.empty && again.isBuy === isBuy && funding === 'unknown' && !arrived;
  const depositing = dep.busy;
  const twoSteps = blocked || offered || depositing;

  // FTMEME cannot be minted here: a deposit needs tokens that are already in the wallet.
  const [held, setHeldTokens] = useState<{ of: string; units: bigint }>();
  const mustHold = twoSteps && !token.mintable;
  useEffect(() => {
    if (!mustHold || !account) return;
    let live = true;
    const look = () =>
      void publicClient
        .readContract({ address: token.underlying, abi: erc20Abi, functionName: 'balanceOf', args: [account] })
        .then((x) => live && setHeldTokens({ of: account, units: (x as bigint) / token.rate }))
        .catch(() => undefined); // the next look tries again
    look();
    const poll = setInterval(look, 10_000);
    return () => {
      live = false;
      clearInterval(poll);
    };
  }, [mustHold, account, token]);
  const inWallet = held && held.of === account ? held.units : undefined;
  const wanted = v.parse(asset, v.defaults.deposit[asset]);
  const units = token.mintable || inWallet === undefined || inWallet > wanted ? wanted : inWallet;
  const buyFirst = !token.mintable && inWallet === 0n;

  const startDeposit = async () => {
    show(start.current);
    setDepositOf(asset);
    let done: Arrival | undefined;
    const ok = await dep.run(async (step, tx) => {
      done = await deposit(asset, amount(asset, units), step, tx);
      onChange();
      return done.text;
    });
    if (ok) balances.setArrival(done);
  };

  // The deposit is done: on to the order.
  useEffect(() => {
    if (!arrival) return;
    setIsBuy(arrival.asset === 'quote');
    show(form.current);
  }, [arrival]);

  const place = () => {
    setWaitedIn(undefined);
    balances.setArrival(undefined);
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
      const now = await balances.check(asset, least);
      if (now === 'never' || now === 'short')
        throw new Error(`Nothing was sent: you have no ${token.symbol} to ${side} with. Deposit first.`);
      const price = ladder.prices[chosen];
      setLimit(price); // keep showing it, even if the ladder moves while this runs or nothing is sent
      // Meme market: nothing is signed if the order would be refused, or could not settle.
      const checkOpen = async (b: BatchView) => {
        const now = (await readMemePrice(v, b)).pause;
        if (now) throw new Error(`The market is paused, so nothing was sent. ${now.why} ${now.next}`);
        if ((isBuy ? b.buys : b.sells).length >= PER_SIDE)
          throw new Error(`This batch already has ${PER_SIDE} ${isBuy ? 'buy' : 'sell'} orders. Try the next one.`);
      };
      const { step: tick, sent: hash } = await sendAtPrice({
        price,
        show: v.price,
        read: () => readBatch(undefined, v),
        check: v.creator ? checkOpen : undefined,
        encrypt: async (tick) => {
          step('Encrypting size and limit in your browser (this can take a few seconds)…');
          return encryptValues(await sdk(), MARKET, account, [
            { value: units, type: 'euint64' },
            { value: BigInt(tick), type: 'euint8' },
          ]);
        },
        send: async ({ handles, inputProof }, now) => {
          step('Sending the order: only ciphertext and a proof leave your browser…');
          const sent = await write(MARKET, marketAbi, 'placeOrder', [isBuy, handles[0], handles[1], inputProof]);
          tx('placeOrder', sent);
          setInBatch(slot(now.id));
          return sent;
        },
      }).catch((e: unknown) => {
        onChange(); // show the prices as they are now
        throw e;
      });
      // The order is on chain either way: failing to look it up must not look like a failed order.
      const landed = await landedOrder(hash, v).catch(() => undefined);
      const order = landed && { ...landed, step: tick, price };
      setLimit(limit);
      onPlaced(order);
      if (!order) return 'Order placed. Open it under "My orders" to check its limit.';
      const real = movedLimit(order);
      if (real !== undefined)
        return `Order ${order.id} placed, but its limit is ${v.price(real)}, not ${v.price(price)}: the prices moved as it landed. You can cancel it under "My orders".`;
      return `Order ${order.id} placed. It is open under "My orders": compare what the public sees with what you see.`;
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
  const depositText = buyFirst
    ? `Buy ${token.symbol} first`
    : token.mintable
      ? 'Get test tokens and deposit'
      : `Deposit ${token.symbol}`;
  const toDeposit = buyFirst ? () => setIsBuy(true) : () => void startDeposit();
  const depositOff = depositing || act.busy || (!token.mintable && inWallet === undefined);
  const why = offered
    ? `Order ${again.id} had nothing to trade, because your ${token.symbol} balance did not cover it.`
    : funding === 'short' && have !== undefined && have > 0n
      ? `A ${side} pays with ${token.symbol}, and your ${amount(asset, have)} is too little for the smallest order.`
      : `A ${side} pays with ${token.symbol}, and ${funding === 'short' ? 'your balance is 0' : 'you have none here yet'}.`;
  return (
    <>
      {twoSteps && (
        <section ref={start} tabIndex={-1} className="step">
          <h2>{buyFirst ? `1. Get ${token.symbol}` : '1. Get test tokens'}</h2>
          <p>{why}</p>
          <button className="btn arrow wide" onClick={toDeposit} disabled={depositOff}>
            {depositing ? 'Working…' : depositText}
          </button>
          <p className="small muted">
            {buyFirst
              ? `${token.symbol} is not free to mint here. What you buy goes into your encrypted balance, and you can sell it from there.`
              : `Deposits ${amount(asset, units)} ${token.symbol}${token.mintable ? ', free,' : ' from your wallet'} into your encrypted balance. ${guest ? 'Your guest wallet signs by itself. It can take a minute or two.' : 'Your wallet asks you to confirm up to 5 times.'}`}
          </p>
          <Status s={dep.busy || (dep.error && depositOf === asset) ? dep : NONE} />
        </section>
      )}
      <section ref={form} tabIndex={-1}>
        {twoSteps ? <h2>2. Place your order</h2> : <h2 className="label">Place an order</h2>}
        {arrived && !act.busy && !twoSteps && (
          <Status
            s={{
              busy: false,
              error: '',
              notReady: false,
              txs: arrival.txs,
              status: `${arrival.text} Now place your order.`,
            }}
          />
        )}
        {again && !again.empty && !act.busy && (
          <p className="small" role="status">
            <b>Trying order {again.id.toString()} again.</b>{' '}
            {again.size === undefined
              ? 'Its size and price are private, and this page has not decrypted them: check them below, then place it.'
              : 'Check the size and price below, then place it.'}
          </p>
        )}
        {v.creator && mine && (
          <div className="status plain" role="status">
            <b>This wallet created {TOKENS.base.symbol}.</b> How much it buys or sells here becomes public when the
            batch settles. Its size and limit stay private.
          </div>
        )}
        <div className="seg" role="group" aria-label="Side">
          <button aria-pressed={isBuy} onClick={() => setIsBuy(true)} disabled={depositing}>
            Buy
          </button>
          <button aria-pressed={!isBuy} onClick={() => setIsBuy(false)} disabled={depositing}>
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
            <label htmlFor="limit">
              {isBuy ? `Pay at most (price ${v.per})` : `Sell for at least (price ${v.per})`}
            </label>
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
                <b>{v.price(limit)} is not on this batch&apos;s price ladder.</b> We chose the price near the current
                one: check it before you place the order.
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
        {funding === 'unknown' && !depositing && !arrived && !act.busy && (
          <div className="small" role="status">
            Your {token.symbol} balance is encrypted, so this page can&apos;t tell if it covers this order.
            <button className="link" onClick={() => void reveal.run(balances.decrypt)} disabled={reveal.busy}>
              {reveal.busy ? 'Decrypting…' : 'Decrypt my balance'}
            </button>
          </div>
        )}
        {funding === 'enough' && have !== undefined && (
          <p className="small" role="status">
            You have{' '}
            <b>
              {amount(asset, have)} {token.symbol}
            </b>
            , decrypted in your browser.
          </p>
        )}
        {(reveal.busy || reveal.error) && <Status s={reveal} />}
        {blocked || depositing ? (
          <>
            <p className="status plain" role="status">
              {depositing ? (
                <b>Your deposit is on its way. Then you can place your order.</b>
              ) : (
                <>
                  <b>{buyFirst ? 'Nothing to sell yet.' : 'Deposit first.'}</b> Without {token.symbol}, this order would
                  trade nothing.
                </>
              )}
            </p>
            <button className="secondary again" onClick={toDeposit} disabled={depositOff}>
              {depositing ? 'Working…' : depositText}
            </button>
          </>
        ) : offerWait ? (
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
                  <button
                    key="anyway"
                    className="link"
                    onClick={place}
                    disabled={!account || !ladder || funding === 'checking'}
                  >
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
              disabled={act.busy || justOpened || funding === 'checking' || !account || !ladder}
            >
              {act.busy
                ? 'Working…'
                : !account
                  ? 'Connect your wallet to trade'
                  : funding === 'checking'
                    ? 'Checking your balance…'
                    : `Place encrypted ${isBuy ? 'buy' : 'sell'}`}
            </button>
          </>
        )}
        <Status s={act} />
        <p className="small muted">
          Size and price are encrypted in your browser; the side (buy or sell) is public. Deposit more or withdraw under{' '}
          <a href="#balance">Your encrypted balance</a>.
        </p>
      </section>
    </>
  );
}
