import Link from 'next/link';

import attacks from '@/generated/attacks.json';
import results from '@/generated/results.json';
import twoTraders from '@/generated/two-traders.json';
import { Cipher } from '@/components/Cipher';
import { Facts } from '@/components/Facts';
import { HeroOrder } from '@/components/HeroOrder';
import { RecordedOrder } from '@/components/RecordedOrder';
import { addressUrl, MARKET, REPO_URL, short } from '@/lib/config';
import { readable, utc } from '@/lib/readable';

const pub = twoTraders.public;
const fat = twoTraders.fathom;
const { scan, whatHappened: what, observerReadsFromCalldata: read } = pub;
// The wording below is for a swap that fixes what the trader receives. Another kind needs its own words.
if (pub.swapKind !== 'exact-output') throw new Error('two-traders.json: the page describes an exact-output swap');
const larger = (Number(scan.thisLossUsd) / Number(scan.averageLossUsd)).toFixed(1);
// The record keeps the start of the order's two handles, in the line that checked them on testnet.
const [, sizeHandle, limitHandle] =
  /ciphertext handles \((0x[0-9a-f]+…), (0x[0-9a-f]+…)\)/.exec(fat.checkedOnTestnet.join('\n')) ?? [];
if (!sizeHandle || !limitHandle) throw new Error("two-traders.json: the testnet order's handles are missing");

// The four numbers under the top section. Each is read from its record, and links to it.
const { sandwiches, reference } = results;
const recordUrl = (path: string) => `${REPO_URL}/blob/main/${path}`;
const numbers = [
  {
    value: sandwiches.cases,
    text: `sandwich attacks we found on PancakeSwap V2 in ${sandwiches.hours} hours`,
    record: sandwiches.record,
  },
  { value: `$${sandwiches.lossUsd}`, text: 'lost by those traders', record: sandwiches.record },
  { value: `${attacks.held} of ${attacks.of}`, text: 'attacks on Fathom held on testnet', record: attacks.source },
  {
    value: `${reference.matched} of ${reference.of}`,
    text: 'test batches matched our reference exactly (local simulation)',
    record: reference.record,
  },
];

export default function Home() {
  return (
    <main className="home">
      <div className="wrap hero">
        <div>
          <p className="label live">Live on BSC testnet</p>
          <h1>Trade without showing your hand.</h1>
          <p className="lead">
            Fathom is a private market on BNB Chain. Your order size, price limit and balance stay encrypted, so bots
            can&apos;t read them and trade ahead of you. Whether you buy or sell is public.
          </p>
          <div className="acts">
            <div>
              <Link href="/trade" className="btn arrow">
                Try as a guest
              </Link>
              <p className="small muted">No wallet needed. Test tokens only.</p>
            </div>
            <a href="#recorded-order" className="strong">
              See a real order, no wallet needed
            </a>
          </div>
        </div>
        <HeroOrder />
      </div>
      <div className="wrap" aria-hidden="true">
        <div className="depth" />
      </div>
      <div className="wrap numbers">
        <ul>
          {numbers.map((n) => (
            <li key={n.text}>
              <a href={recordUrl(n.record)}>
                <b>{n.value}</b> <span>{n.text}</span>
              </a>
            </li>
          ))}
        </ul>
        <p className="small muted">
          The first two are from our own scan of BNB Chain mainnet: PancakeSwap V2 only, {utc(sandwiches.fromTime)} to{' '}
          {utc(sandwiches.toTime)}, blocks {sandwiches.fromBlock} to {sandwiches.toBlock}.
        </p>
      </div>

      <section className="first">
        <div className="wrap">
          <div className="head">
            <span className="label">The problem</span>
            <h2>Two traders, one difference</h2>
          </div>
          <div className="two">
            <div className="public">
              <span className="label">Real BSC case, mainnet</span>
              <h3>A public swap on PancakeSwap</h3>
              <p className="small muted">{pub.label}</p>
              <p>Anyone watching the chain read this from the transaction before it was mined:</p>
              <Facts
                rows={[
                  ['Trader', 'the wallet address'],
                  ['Direction', read.direction.replace('->', '→')],
                  ['Receives exactly', readable(read.fixedAmount)],
                  ['Pays at most', `${readable(read.limit, 5)} (${readable(read.slippageAllowed)})`],
                ]}
              />
              <p>
                This trader fixed the amount to receive and set a maximum to pay. A bot bought just before them in the
                same block and sold just after. They paid <b>{readable(what.paid, 5)}</b>, almost all of their maximum.
                Without the front-run the same tokens would have cost {readable(what.sameTokensWouldHaveCost, 5)}.
              </p>
              <dl className="loss">
                <div>
                  <dt>lost by this trader</dt>
                  <dd>${scan.thisLossUsd}</dd>
                </div>
                <div>
                  <dt>average loss across all {scan.cases} cases we found</dt>
                  <dd>${scan.averageLossUsd}</dd>
                </div>
              </dl>
              <p className="small muted">
                <b>Larger than typical:</b> about {larger} times the average; the median is ${scan.medianLossUsd}. It is
                the largest of the {scan.routerCases} cases where the trader called PancakeSwap&apos;s own router, the
                ones whose exact terms we can decode. Among all {scan.cases}, {scan.casesWithLargerLoss} lost more, up
                to ${scan.largestLossUsd}. PancakeSwap V2 only, {utc(scan.fromTime)} to {utc(scan.toTime)}, blocks{' '}
                {scan.fromBlock} to {scan.toBlock}.
              </p>
              <details className="more small muted">
                <summary>How the loss is worked out</summary>
                <p>
                  The same way for every case, so they can be compared: the tokens the trader&apos;s payment would have
                  bought just before the front-run, minus the tokens they got, valued at the pool&apos;s price at that
                  moment. Here that is {readable(what.samePaymentWouldHaveBought, 6)} minus {readable(what.got, 6)}:{' '}
                  {readable(what.lossInTokens)}, or ${what.lossUsd}.
                </p>
                <p>
                  This trader did receive the exact amount they asked for, so what they felt is the extra cost:{' '}
                  {readable(what.paid, 5)} minus {readable(what.sameTokensWouldHaveCost, 5)} is{' '}
                  {readable(what.overpaid)}, or ${what.overpaidUsd}. It is slightly more than ${what.lossUsd} because
                  the pool&apos;s price rises as you buy, and it charges a 0.25% fee.
                </p>
              </details>
              <p className="small muted">
                Numbers are rounded for reading. Exact values are in{' '}
                <a href={`${REPO_URL}/blob/main/evidence/data/two-traders.json`}>the record</a> and the transactions:{' '}
                <a href={pub.victimTx}>victim</a>, <a href={pub.frontRunTx}>front-run</a>,{' '}
                <a href={pub.backRunTx}>back-run</a> (block {pub.block}, {pub.pair}).
              </p>
            </div>

            <div className="owner">
              <span className="label">Fathom, BSC testnet</span>
              <h3>An order on Fathom</h3>
              <p className="small muted">{fat.label}</p>
              <p>Anyone watching the chain reads this from the order transaction:</p>
              <Facts
                rows={[
                  ['Trader', 'the wallet address'],
                  ['Direction', fat.observerReadsFromCalldata.direction],
                  ['Size', <Cipher key="size" note={`${fat.observerReadsFromCalldata.size}, ${sizeHandle}`} />],
                  ['Limit', <Cipher key="limit" note={`${fat.observerReadsFromCalldata.limit}, ${limitHandle}`} />],
                ]}
              />
              <p className="claim">{fat.sandwich}</p>
              <p>The observer never learns: {fat.observerCannotRead.join(', ')}.</p>
              <p className="small muted">
                <a href={fat.orderTx}>Order transaction</a> (batch {fat.batch}).
              </p>
            </div>
          </div>
        </div>
      </section>

      <RecordedOrder />

      <section>
        <div className="wrap">
          <div className="head">
            <span className="label">Try it</span>
            <h2>Try it in about 5 minutes</h2>
          </div>
          <ol className="three">
            <li>
              <h3>Start</h3>
              <p>Press Try as a guest. Your browser makes a test wallet, and we send it a little gas.</p>
            </li>
            <li>
              <h3>Get test tokens</h3>
              <p>One button puts free test tokens into your encrypted balance.</p>
            </li>
            <li>
              <h3>Place an order</h3>
              <p>Pick a size and a price. When the batch closes, decrypt your result.</p>
            </li>
          </ol>
          <p>Prefer your own wallet? MetaMask works too.</p>
          <Link href="/trade" className="btn arrow">
            Start trading
          </Link>
        </div>
      </section>

      <section className="band">
        <div className="wrap">
          <p className="count">
            {attacks.held}/{attacks.of}
          </p>
          <div>
            <h2>Attacks held on testnet</h2>
            <p>
              Run on BSC testnet on {utc(attacks.startedAt).split(',')[0]}: front-running, probing, overdraft, double
              settle, reading other traders&apos; values, and more. Each one links to its transactions.
            </p>
            <p className="small">
              Market contract <a href={addressUrl(MARKET)}>{short(MARKET)}</a>. Every address, transaction and attack
              run can be re-checked by anyone with <code>pnpm verify</code>, which uses only a public RPC.
            </p>
          </div>
          <a href={`${REPO_URL}/blob/main/docs/JUDGES.md`} className="btn arrow">
            See the attacks
          </a>
        </div>
      </section>
    </main>
  );
}
