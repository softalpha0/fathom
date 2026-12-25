'use client';

// Trade before a wallet is ready: what to do next, and a way to see an order without one.
import Link from 'next/link';

import { useWallet } from '@/lib/wallet';

import { Status } from './Status';
import { useAction } from './useAction';

export function ConnectStep({ meme = false }: { meme?: boolean }) {
  const { account, hasWallet, connect, switchChain } = useWallet();
  const act = useAction();
  const run = (f: () => Promise<void>) => () =>
    void act.run(async (step) => {
      step('Confirm in your wallet…');
      await f();
      return 'Connected.';
    });
  return (
    <>
      <section>
        <span className="label">To trade</span>
        <h2>{account ? 'Switch network' : 'Connect a wallet'}</h2>
        {account ? (
          <>
            <p>Your wallet is on another network. Fathom runs on BSC testnet only.</p>
            <button className="btn arrow" onClick={run(switchChain)} disabled={act.busy}>
              Switch to BSC testnet
            </button>
          </>
        ) : hasWallet ? (
          <>
            <p>
              {meme
                ? 'Then get free test dollars, deposit them, and place a buy order. Your browser encrypts its size and price.'
                : 'Then get free test tokens, deposit them, and place an order. Your browser encrypts its size and price.'}
            </p>
            <button className="btn arrow" onClick={run(connect)} disabled={act.busy}>
              Connect wallet
            </button>
          </>
        ) : (
          <p>
            No browser wallet found. On a phone, open this page inside your wallet app&apos;s browser (MetaMask, Trust,
            OKX, Rabby). On a computer, install MetaMask.
          </p>
        )}
        <Status s={act} />
      </section>
      <section>
        <span className="label">Without a wallet</span>
        <h3>See a real order</h3>
        <p className="muted">
          Step through one recorded batch{meme && ' of our BNB market'}: the order, the match, the settlement and the
          fill, as the public sees them and as the trader sees them.
        </p>
        <Link href="/#recorded-order" className="strong">
          Open the recorded order
        </Link>
      </section>
    </>
  );
}
