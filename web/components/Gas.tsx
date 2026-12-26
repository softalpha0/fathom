'use client';

// The wallet's tBNB. It pays network fees and nothing else, and the page says so: it is not a balance to trade with.
import { useEffect, useState } from 'react';
import { formatEther } from 'viem';

import { FAUCET_URL, publicClient } from '@/lib/config';
import { GUEST_LOW_GAS } from '@/lib/guest';
import { useWallet } from '@/lib/wallet';

const LOW_GAS = 5_000_000_000_000_000n; // 0.005 tBNB

export function Gas({ refreshKey, onlyLow = false }: { refreshKey: number; onlyLow?: boolean }) {
  const { account, guest } = useWallet();
  const [tbnb, setTbnb] = useState<bigint>();
  useEffect(() => {
    if (account) void publicClient.getBalance({ address: account }).then(setTbnb);
  }, [account, refreshKey]);

  if (tbnb === undefined) return null;
  const low = tbnb < (guest ? GUEST_LOW_GAS : LOW_GAS);
  if (onlyLow && !low) return null;
  const gas = `${Number(formatEther(tbnb)).toFixed(4)} tBNB`;
  return (
    <p className={low ? 'gas low' : 'gas'} role="status">
      <span className="label">Gas</span>
      <span>
        {low ? (
          <>
            <b>Low gas:</b> you have {gas}. That may not be enough for network fees: get free tBNB from the{' '}
            <a href={FAUCET_URL}>BNB Chain testnet faucet</a>, then reload.
          </>
        ) : (
          <>
            You have <b>{gas}</b>, enough for network fees.
          </>
        )}{' '}
        This is only for gas. You trade with test tokens, which you deposit separately.
      </span>
    </p>
  );
}
