'use client';

import { useEffect, useState } from 'react';
import { formatEther } from 'viem';

import { BatchPanel, useBatch } from '@/components/Batch';
import { BotStatus } from '@/components/BotStatus';
import { Funds } from '@/components/Funds';
import { MyOrders } from '@/components/MyOrders';
import { OrderForm } from '@/components/OrderForm';
import { chain, FAUCET_URL, publicClient } from '@/lib/config';
import { useWallet } from '@/lib/wallet';

export default function Trade() {
  const { account, chainId, hasWallet, connect, switchChain } = useWallet();
  const [refreshKey, setRefreshKey] = useState(0);
  const refresh = () => setRefreshKey((k) => k + 1);
  const batch = useBatch(refreshKey);
  const [tbnb, setTbnb] = useState<bigint>();
  const [placed, setPlaced] = useState<{ by: string; id: bigint }>();

  useEffect(() => {
    if (account) void publicClient.getBalance({ address: account }).then(setTbnb);
  }, [account, refreshKey]);

  const ready = account && chainId === chain.id;
  return (
    <main>
      <h1>Trade</h1>
      <p className="lead">
        BNB against USD in 5-minute batches, on BSC testnet with test tokens.{' '}
        <span className="tag sim">test tokens, no value</span>
        <span className="tag live">live on BSC testnet</span>
      </p>

      {!ready && (
        <section className="card">
          <h2>1. Connect</h2>
          {!hasWallet ? (
            <p>
              No browser wallet found. On a phone, open this page inside your wallet app&apos;s browser (MetaMask,
              Trust, OKX, Rabby). On a computer, install MetaMask.
            </p>
          ) : !account ? (
            <button onClick={() => void connect()}>Connect wallet</button>
          ) : (
            <button onClick={() => void switchChain()}>Switch to BSC testnet</button>
          )}
        </section>
      )}

      {ready && tbnb !== undefined && (
        <section className="card">
          <h2>Gas</h2>
          <p>
            You have <b>{Number(formatEther(tbnb)).toFixed(4)} tBNB</b> for gas.{' '}
            {tbnb < 5_000_000_000_000_000n ? (
              <>
                That may not be enough: get free tBNB from the <a href={FAUCET_URL}>BNB Chain testnet faucet</a>, then
                reload.
              </>
            ) : (
              'Enough for a deposit, an order and a settle.'
            )}
          </p>
        </section>
      )}

      {ready && <Funds refreshKey={refreshKey} onChange={refresh} />}
      <BatchPanel state={batch} onChange={refresh} />
      <BotStatus />
      {ready && (
        <OrderForm
          batch={batch.batch}
          left={batch.left}
          onPlaced={(id) => {
            if (id !== undefined) setPlaced({ by: account, id });
            refresh();
          }}
        />
      )}
      {ready && (
        <MyOrders
          key={account}
          refreshKey={refreshKey}
          placed={placed?.by === account ? placed.id : undefined}
          openBatch={batch.batch?.id}
          onChange={refresh}
        />
      )}
    </main>
  );
}
