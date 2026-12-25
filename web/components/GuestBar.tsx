'use client';

// Stays on every page while a guest wallet is in use: what it is, and how to delete it.
import { useState } from 'react';

import { useWallet } from '@/lib/wallet';

export function GuestBar() {
  const { guest, forgetGuest } = useWallet();
  const [asking, setAsking] = useState(false);
  if (!guest) return null;
  return (
    <aside className="guestbar" aria-label="Guest wallet">
      <div className="wrap">
        {asking ? (
          <>
            <p role="status">
              <b>Forget this wallet?</b> Its key is deleted from this browser. Nobody can reach its test tokens and
              orders again.
            </p>
            <div className="row">
              <button
                onClick={() => {
                  setAsking(false);
                  forgetGuest();
                }}
              >
                Yes, forget it
              </button>
              <button className="secondary" onClick={() => setAsking(false)}>
                Keep it
              </button>
            </div>
          </>
        ) : (
          <>
            <p>
              <b>Guest wallet. Testnet only. Never send real money here.</b> Its key is kept only in this browser:
              clearing the browser&apos;s data loses it.
            </p>
            <button className="secondary" onClick={() => setAsking(true)}>
              Forget this wallet
            </button>
          </>
        )}
      </div>
    </aside>
  );
}
