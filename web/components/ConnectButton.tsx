'use client';

import { useState } from 'react';

import { chain, short } from '@/lib/config';
import { useWallet } from '@/lib/wallet';

export function ConnectButton() {
  const { account, chainId, connect, switchChain } = useWallet();
  const [err, setErr] = useState('');
  const run = (f: () => Promise<void>) => () => {
    setErr('');
    f().catch((e: unknown) =>
      setErr((e as { shortMessage?: string; message: string }).shortMessage ?? (e as Error).message),
    );
  };
  if (!account)
    return (
      <span>
        <button onClick={run(connect)}>Connect wallet</button>
        {err && (
          <span className="small" style={{ color: 'var(--bad)', marginLeft: 8 }}>
            {err}
          </span>
        )}
      </span>
    );
  if (chainId !== chain.id)
    return (
      <button onClick={run(switchChain)} title="Fathom runs on BSC testnet">
        Switch to BSC testnet
      </button>
    );
  return <span className="tag live mono">{short(account, 4)}</span>;
}
