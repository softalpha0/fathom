'use client';

import { useState } from 'react';

import { chain, short } from '@/lib/config';
import { useWallet } from '@/lib/wallet';

export function ConnectButton() {
  const { account, chainId, guest, connect, switchChain } = useWallet();
  const [err, setErr] = useState('');
  const run = (f: () => Promise<void>) => () => {
    setErr('');
    f().catch((e: unknown) =>
      setErr((e as { shortMessage?: string; message: string }).shortMessage ?? (e as Error).message),
    );
  };
  if (!account || chainId !== chain.id)
    return (
      <span className="connect">
        {account ? (
          <button onClick={run(switchChain)} title="Fathom runs on BSC testnet">
            Switch to BSC testnet
          </button>
        ) : (
          <button onClick={run(connect)}>Connect wallet</button>
        )}
        {err && <span role="alert">{err}</span>}
      </span>
    );
  return <span className="tag live mono">{guest ? `Guest ${short(account, 4)}` : short(account, 4)}</span>;
}
