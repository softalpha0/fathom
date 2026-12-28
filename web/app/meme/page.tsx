'use client';

// The Four.meme market: the Trade page's components on another market (lib/venue.ts), plus its two warnings and what
// is public about the creator's wallet.
import { useState } from 'react';

import { BatchPanel, useBatch } from '@/components/Batch';
import { ConnectStep } from '@/components/ConnectStep';
import { Funds } from '@/components/Funds';
import { Gas } from '@/components/Gas';
import { AboutToken, WhoSeesWhat } from '@/components/MemeFacts';
import { PauseNotice, ServiceStatus, ServiceTag, useService } from '@/components/MemeNotices';
import { MyOrders } from '@/components/MyOrders';
import { type Again, OrderForm } from '@/components/OrderForm';
import { useBalances } from '@/components/useBalances';
import { chain } from '@/lib/config';
import { MEME, VenueContext } from '@/lib/venue';
import type { Placed } from '@/lib/limit';
import { useWallet } from '@/lib/wallet';

export default function Meme() {
  const { account, chainId } = useWallet();
  const [refreshKey, setRefreshKey] = useState(0);
  const refresh = () => setRefreshKey((k) => k + 1);
  const state = useBatch(refreshKey, MEME);
  const { batch, left, pause } = state;
  const service = useService();
  const balances = useBalances(refreshKey, MEME);
  const [placed, setPlaced] = useState<{ by: string; order: Placed }>();
  const [again, setAgain] = useState<{ by: string; order: Again }>();

  const ready = account && chainId === chain.id;
  return (
    <VenueContext value={MEME}>
      <main className="wrap">
        <div className="title">
          <div>
            <h1>FTMEME / USD</h1>
            <p className="strong">Holders trade privately. The creator&apos;s wallet can&apos;t.</p>
            <p className="muted">
              FTMEME is our own test token with no value. We launched it with OpenFour&apos;s official developer
              toolkit, on our own testnet copy. It is not listed on four.meme.
            </p>
          </div>
          <div className="tags">
            <span className="tag">Test token, no value</span>
            <span className="tag">BSC testnet</span>
            {batch && <span className={pause ? 'tag sim' : 'tag live'}>Market {pause ? 'paused' : 'open'}</span>}
            <ServiceTag state={service} name="Service " />
          </div>
        </div>

        {ready && <Gas refreshKey={refreshKey} onlyLow />}

        {ready ? (
          <div className="desk">
            <div className="d-form">
              <OrderForm
                key={account}
                balances={balances}
                onChange={refresh}
                batch={batch}
                left={left}
                pause={pause}
                service={service}
                again={again?.by === account ? again.order : undefined}
                onPlaced={(order) => {
                  setAgain(undefined);
                  if (order) setPlaced({ by: account, order });
                  refresh();
                }}
              />
            </div>
            <div className="d-mine">
              <MyOrders
                key={account}
                refreshKey={refreshKey}
                placed={placed?.by === account ? placed.order : undefined}
                openBatch={batch?.id}
                left={left}
                onAgain={(order) => setAgain({ by: account, order })}
                onChange={refresh}
              />
              <Funds balances={balances} onChange={refresh} />
            </div>
            <div className="d-batch">
              <BatchPanel state={state} onChange={refresh} />
              <ServiceStatus state={service} />
            </div>
          </div>
        ) : (
          <div className="desk guest">
            <div className="d-form">
              {pause && (
                <section>
                  <PauseNotice pause={pause} />
                </section>
              )}
              <ConnectStep meme />
            </div>
            <div className="d-batch">
              <BatchPanel state={state} onChange={refresh} />
              <ServiceStatus state={service} />
            </div>
          </div>
        )}

        <div className="meme-facts">
          <WhoSeesWhat />
          <AboutToken />
        </div>
      </main>
    </VenueContext>
  );
}
