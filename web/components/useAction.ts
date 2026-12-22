'use client';

import { useCallback, useState } from 'react';

export interface ActionState {
  busy: boolean;
  status: string;
  error: string;
  txs: { label: string; hash: string }[];
}

/** Runs one user action at a time, with a status line, the transactions it sent and a readable error. */
export function useAction() {
  const [state, setState] = useState<ActionState>({ busy: false, status: '', error: '', txs: [] });
  const run = useCallback(
    async (
      f: (step: (s: string) => void, tx: (label: string, hash: string) => void) => Promise<string | void>,
    ): Promise<boolean> => {
      setState({ busy: true, status: 'Starting…', error: '', txs: [] });
      const step = (status: string) => setState((s) => ({ ...s, status }));
      const tx = (label: string, hash: string) => setState((s) => ({ ...s, txs: [...s.txs, { label, hash }] }));
      try {
        const done = await f(step, tx);
        setState((s) => ({ ...s, busy: false, status: done || 'Done.' }));
        return true;
      } catch (e) {
        const err = e as { shortMessage?: string; details?: string; message?: string };
        const msg = err.shortMessage ?? err.message ?? String(e);
        setState((s) => ({ ...s, busy: false, status: '', error: msg.split('\n')[0] }));
        return false;
      }
    },
    [],
  );
  return { ...state, run };
}
