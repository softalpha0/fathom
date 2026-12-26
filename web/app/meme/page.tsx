'use client';

// The Four.meme market: the Trade page's components on another market (lib/venue.ts), plus its two warnings and what
// is public about the creator's wallet.
import { useEffect, useState } from 'react';
import { formatEther } from 'viem';

import { BatchPanel, useBatch } from '@/components/Batch';
import { ConnectStep } from '@/components/ConnectStep';
import { Funds } from '@/components/Funds';
import { AboutToken, WhoSeesWhat } from '@/components/MemeFacts';
import { PauseNotice, ServiceStatus, ServiceTag, useService } from '@/components/MemeNotices';
import { MyOrders } from '@/components/MyOrders';
import { type Again, OrderForm } from '@/components/OrderForm';
import { chain, FAUCET_URL, publicClient } from '@/lib/config';
import { MEME, VenueContext } from '@/lib/venue';
import { GUEST_LOW_GAS } from '@/lib/guest';
import { useWallet } from '@/lib/wallet';

const LOW_GAS = 5_000_000_000_000_000n; // 0.005 tBNB, as on the Trade page

export default function Meme() {
  const { account, chainId, guest } = useWallet();
  const lowGas = guest ? GUEST_LOW_GAS : LOW_GAS;
  const [refreshKey, setRefreshKey] = useState(0);
  const refresh = () => setRefreshKey((k) => k + 1);
  const state = useBatch(refreshKey, MEME);
  const { batch, left, pause } = state;
  const service = useService();
  const [tbnb, setTbnb] = useState<bigint>();
  const [placed, setPlaced] = useState<{ by: string; id: bigint }>();
  const [again, setAgain] = useState<{ by: string; order: Again }>();

  useEffect(() => {
    if (account) void publicClient.getBalance({ address: account }).then(setTbnb);
  }, [account, refreshKey]);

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

        {ready && tbnb !== undefined && tbnb < lowGas && (
          <p className="gas low" role="status">
            <span className="label">Gas</span>
            <span>
              <b>Low gas:</b> you have {Number(formatEther(tbnb)).toFixed(4)} tBNB. That may not be enough: get free
              tBNB from the <a href={FAUCET_URL}>BNB Chain testnet faucet</a>, then reload.
            </span>
          </p>
        )}

        {ready ? (
          <div className="desk">
            <div className="d-form">
              <OrderForm
                batch={batch}
                left={left}
                pause={pause}
                service={service}
                again={again?.by === account ? again.order : undefined}
                onPlaced={(id) => {
                  setAgain(undefined);
                  if (id !== undefined) setPlaced({ by: account, id });
                  refresh();
                }}
              />
            </div>
            <div className="d-mine">
              <MyOrders
                key={account}
                refreshKey={refreshKey}
                placed={placed?.by === account ? placed.id : undefined}
                openBatch={batch?.id}
                onAgain={(order) => setAgain({ by: account, order })}
                onChange={refresh}
              />
              <Funds refreshKey={refreshKey} onChange={refresh} />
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
