'use client';

import { useState } from 'react';

import { BatchPanel, useBatch } from '@/components/Batch';
import { BotStatus, BotTag, useBot } from '@/components/BotStatus';
import { ConnectStep } from '@/components/ConnectStep';
import { Funds } from '@/components/Funds';
import { Gas } from '@/components/Gas';
import { MyOrders } from '@/components/MyOrders';
import { type Again, OrderForm } from '@/components/OrderForm';
import { useBalances } from '@/components/useBalances';
import { chain } from '@/lib/config';
import type { Placed } from '@/lib/limit';
import { useWallet } from '@/lib/wallet';

export default function Trade() {
  const { account, chainId } = useWallet();
  const [refreshKey, setRefreshKey] = useState(0);
  const refresh = () => setRefreshKey((k) => k + 1);
  const batch = useBatch(refreshKey);
  const bot = useBot();
  const balances = useBalances(refreshKey);
  const [placed, setPlaced] = useState<{ by: string; order: Placed }>();
  const [again, setAgain] = useState<{ by: string; order: Again }>();

  const ready = account && chainId === chain.id;
  return (
    <main className="wrap">
      <div className="title">
        <div>
          <h1>BNB / USD</h1>
          <p className="muted">BNB against USD in 5-minute batches, on BSC testnet with test tokens.</p>
        </div>
        <div className="tags">
          <span className="tag">Test tokens, no value</span>
          <span className="tag">BSC testnet</span>
          <BotTag bot={bot} />
        </div>
      </div>

      {ready && <Gas refreshKey={refreshKey} />}

      {/* In the order a phone shows them. On a wide screen the batch is on the left and the order form on the right. */}
      {ready ? (
        <div className="desk">
          <div className="d-form">
            <OrderForm
              key={account}
              balances={balances}
              onChange={refresh}
              batch={batch.batch}
              left={batch.left}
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
              openBatch={batch.batch?.id}
              left={batch.left}
              onAgain={(order) => setAgain({ by: account, order })}
              onChange={refresh}
            />
            <Funds balances={balances} onChange={refresh} />
          </div>
          <div className="d-batch">
            <BatchPanel state={batch} onChange={refresh} />
            <BotStatus bot={bot} />
          </div>
        </div>
      ) : (
        <div className="desk guest">
          <div className="d-form">
            <ConnectStep />
          </div>
          <div className="d-batch">
            <BatchPanel state={batch} onChange={refresh} />
            <BotStatus bot={bot} />
          </div>
        </div>
      )}
    </main>
  );
}
