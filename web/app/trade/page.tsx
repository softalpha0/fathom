'use client';

import { useEffect, useState } from 'react';
import { formatEther } from 'viem';

import { BatchPanel, useBatch } from '@/components/Batch';
import { BotStatus, BotTag, useBot } from '@/components/BotStatus';
import { ConnectStep } from '@/components/ConnectStep';
import { Funds } from '@/components/Funds';
import { MyOrders } from '@/components/MyOrders';
import { type Again, OrderForm } from '@/components/OrderForm';
import { chain, FAUCET_URL, publicClient } from '@/lib/config';
import { GUEST_LOW_GAS } from '@/lib/guest';
import { useWallet } from '@/lib/wallet';

const LOW_GAS = 5_000_000_000_000_000n; // 0.005 tBNB

export default function Trade() {
  const { account, chainId, guest } = useWallet();
  const lowGas = guest ? GUEST_LOW_GAS : LOW_GAS;
  const [refreshKey, setRefreshKey] = useState(0);
  const refresh = () => setRefreshKey((k) => k + 1);
  const batch = useBatch(refreshKey);
  const bot = useBot();
  const [tbnb, setTbnb] = useState<bigint>();
  const [placed, setPlaced] = useState<{ by: string; id: bigint }>();
  const [again, setAgain] = useState<{ by: string; order: Again }>();

  useEffect(() => {
    if (account) void publicClient.getBalance({ address: account }).then(setTbnb);
  }, [account, refreshKey]);

  const ready = account && chainId === chain.id;
  const gas = tbnb !== undefined && `${Number(formatEther(tbnb)).toFixed(4)} tBNB`;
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

      {ready && tbnb !== undefined && (
        <p className={tbnb < lowGas ? 'gas low' : 'gas'} role="status">
          <span className="label">Gas</span>
          <span>
            {tbnb < lowGas ? (
              <>
                <b>Low gas:</b> you have {gas}. That may not be enough: get free tBNB from the{' '}
                <a href={FAUCET_URL}>BNB Chain testnet faucet</a>, then reload.
              </>
            ) : (
              <>
                You have <b>{gas}</b> for gas.{' '}
                {guest ? 'Enough for a deposit and an order.' : 'Enough for a deposit, an order and a settle.'}
              </>
            )}
          </span>
        </p>
      )}

      {/* In the order a phone shows them. On a wide screen the batch is on the left and the order form on the right. */}
      {ready ? (
        <div className="desk">
          <div className="d-form">
            <OrderForm
              batch={batch.batch}
              left={batch.left}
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
              openBatch={batch.batch?.id}
              onAgain={(order) => setAgain({ by: account, order })}
              onChange={refresh}
            />
            <Funds refreshKey={refreshKey} onChange={refresh} />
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
