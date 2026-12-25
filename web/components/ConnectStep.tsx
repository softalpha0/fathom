'use client';

// Trade before a wallet is ready: what to do next, and a way to see an order without one.
import Link from 'next/link';
import { useEffect, useState } from 'react';

import { FAUCET_URL } from '@/lib/config';
import { GUEST_URL, guestPending, GuestRefused } from '@/lib/guest';
import { guestsWelcome } from '@/lib/guest-status';
import { useWallet } from '@/lib/wallet';

import { Status } from './Status';
import { useAction } from './useAction';

/** True: a new guest gets tBNB now. False: not now. Undefined: still asking. */
function useGuests() {
  const [open, setOpen] = useState<boolean | undefined>(GUEST_URL ? undefined : false);
  useEffect(() => {
    if (!GUEST_URL) return;
    let live = true;
    fetch(`${GUEST_URL}/status`, { cache: 'no-store', signal: AbortSignal.timeout(10_000) })
      .then(async (r) => guestsWelcome(await r.json()) || guestPending())
      .catch(() => guestPending())
      .then((yes) => {
        if (live) setOpen(yes);
      });
    return () => {
      live = false;
    };
  }, []);
  return { open, close: () => setOpen(false) };
}

export function ConnectStep({ meme = false }: { meme?: boolean }) {
  const { account, hasWallet, connect, connectGuest, switchChain } = useWallet();
  const guests = useGuests();
  const act = useAction();
  const run = (f: () => Promise<void>) => () =>
    void act.run(async (step) => {
      step('Confirm in your wallet…');
      await f();
      return 'Connected.';
    });
  const asGuest = () =>
    void act.run(async (step) => {
      try {
        await connectGuest(step);
      } catch (e) {
        // A second try in a minute can work after these; after the others the page shows the other ways instead.
        if (e instanceof GuestRefused && !['busy', 'puzzle', 'unavailable'].includes(e.why)) guests.close();
        throw e;
      }
      return 'Your guest wallet is ready.';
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
            OKX, Rabby). On a computer, install <a href="https://metamask.io/download">MetaMask</a>.
          </p>
        )}
        {!account && guests.open && (
          <div className="guest-try">
            <button className={hasWallet ? 'secondary' : 'btn arrow'} onClick={asGuest} disabled={act.busy}>
              Try as a guest, no wallet needed
            </button>
            <p className="small muted">
              Your browser makes a testnet wallet, and we send it a little free tBNB for gas. Its key never leaves this
              browser.
            </p>
          </div>
        )}
        {!account && guests.open === false && (
          <p className="small muted">
            Guest wallets are not available right now. You can open the recorded order below, or use MetaMask with free
            tBNB from the <a href={FAUCET_URL}>BNB Chain testnet faucet</a>.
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
