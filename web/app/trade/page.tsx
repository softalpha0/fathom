'use client';

import { useEffect, useState } from 'react';
import { formatEther } from 'viem';

import { BatchPanel, useBatch } from '@/components/Batch';
import { Funds } from '@/components/Funds';
import { MyOrders } from '@/components/MyOrders';
import { OrderForm } from '@/components/OrderForm';
import { chain, FAUCET_URL, publicClient, REPO_URL } from '@/lib/config';
import { useWallet } from '@/lib/wallet';

export default function Trade() {
  const { account, chainId, hasWallet, connect, switchChain } = useWallet();
  const [refreshKey, setRefreshKey] = useState(0);
  const refresh = () => setRefreshKey((k) => k + 1);
  const batch = useBatch(refreshKey);
  const [tbnb, setTbnb] = useState<bigint>();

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
      {ready && <OrderForm batch={batch.batch} left={batch.left} onPlaced={refresh} />}
      {ready && <MyOrders refreshKey={refreshKey} onChange={refresh} />}

      <section className="card small muted">
        The other side of your order may be the demo bot: an ordinary trader with its own wallet and no special rights,
        which places one small counter-order when someone trades and settles closed batches. It runs on a GitHub Actions
        schedule and can be late. <a href={`${REPO_URL}/blob/main/docs/BOTS.md`}>How it works</a>.
      </section>
    </main>
  );
}
