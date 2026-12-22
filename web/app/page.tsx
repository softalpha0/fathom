import Link from 'next/link';

import attacks from '@/generated/attacks.json';
import twoTraders from '@/generated/two-traders.json';
import { addressUrl, MARKET, REPO_URL, short } from '@/lib/config';

const pub = twoTraders.public;
const fat = twoTraders.fathom;

export default function Home() {
  return (
    <main>
      <h1>Trade on BNB Chain without showing your order.</h1>
      <p className="lead">
        Fathom is a batch market where your order size, your price limit and your balance stay encrypted on chain (Zama
        FHE). Bots can&apos;t see what you&apos;re about to trade, so they can&apos;t trade in front of you.
      </p>

      <h2>Two traders, one difference</h2>
      <div className="grid2">
        <section className="card pub">
          <span className="tag sim">real BSC case</span>
          <h3>A public swap on PancakeSwap</h3>
          <p className="small muted">{pub.label}</p>
          <p>Anyone watching the chain read this from the transaction before it was mined:</p>
          <dl className="kv">
            <dt>Direction</dt>
            <dd>{pub.observerReadsFromCalldata.direction}</dd>
            <dt>Size</dt>
            <dd>{pub.observerReadsFromCalldata.size}</dd>
            <dt>Accepts down to</dt>
            <dd>
              {pub.observerReadsFromCalldata.minimumAccepted} ({pub.observerReadsFromCalldata.slippageAllowed})
            </dd>
          </dl>
          <p>
            A bot traded just before and just after it in the same block. The trader got{' '}
            <b>{pub.whatHappened.victimGot}</b> instead of {pub.whatHappened.victimWouldHaveGot.split(' (')[0]}.
          </p>
          <p className="small">
            Lost: {pub.whatHappened.victimLost}. <a href={pub.victimTx}>Victim</a> ·{' '}
            <a href={pub.frontRunTx}>front-run</a> · <a href={pub.backRunTx}>back-run</a> (block {pub.block}, {pub.pair}
            )
          </p>
        </section>

        <section className="card you">
          <span className="tag live">Fathom on testnet</span>
          <h3>An order on Fathom</h3>
          <p className="small muted">{fat.label}</p>
          <p>Anyone watching the chain reads this from the order transaction:</p>
          <dl className="kv">
            <dt>Direction</dt>
            <dd>{fat.observerReadsFromCalldata.direction}</dd>
            <dt>Size</dt>
            <dd>{fat.observerReadsFromCalldata.size}</dd>
            <dt>Limit</dt>
            <dd>{fat.observerReadsFromCalldata.limit}</dd>
          </dl>
          <p>{fat.sandwich}</p>
          <p className="small">
            <a href={fat.orderTx}>Order transaction</a> (batch {fat.batch}). The observer never learns:{' '}
            {fat.observerCannotRead.join(', ')}.
          </p>
        </section>
      </div>

      <section className="card">
        <h2>Try it in 90 seconds</h2>
        <ol className="steps">
          <li>
            <b>Connect</b> a wallet on BSC testnet and get a little free tBNB for gas (link on the Trade page).
          </li>
          <li>
            <b>Get test tokens and deposit.</b> One button mints test cWBNBMock and cUSDCMock and puts them in your
            encrypted balance.
          </li>
          <li>
            <b>Place an order.</b> Pick buy or sell, a size and a price. Your browser encrypts them before they leave.
            Then compare what the public sees with what you see.
          </li>
        </ol>
        <Link href="/trade" className="btn">
          Start trading
        </Link>
      </section>

      <section className="card">
        <h2>Checked on chain</h2>
        <p>
          <span className="big">
            {attacks.held} of {attacks.of}
          </span>{' '}
          attacks held on BSC testnet (run {attacks.startedAt.slice(0, 10)}): front-running, probing, overdraft, double
          settle, reading other traders&apos; values, and more.{' '}
          <a href={`${REPO_URL}/blob/main/docs/JUDGES.md`}>See each one with its transactions</a>.
        </p>
        <p className="small muted">
          Market contract <a href={addressUrl(MARKET)}>{short(MARKET)}</a>. Every address, transaction and attack run
          can be re-checked by anyone with <code>pnpm verify</code>, which uses only a public RPC.
        </p>
      </section>
    </main>
  );
}
