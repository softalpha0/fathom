'use client';

import { useCallback, useState } from 'react';

import { NotReadyError } from '@/lib/not-ready';

export interface ActionState {
  busy: boolean;
  status: string;
  error: string;
  /** The error is only that a new value cannot be decrypted yet: not a failure of the user's action. */
  notReady: boolean;
  txs: { label: string; hash: string }[];
}

/** Nothing to report. */
export const NONE: ActionState = { busy: false, status: '', error: '', notReady: false, txs: [] };

/** Runs one user action at a time, with a status line, the transactions it sent and a readable error. */
export function useAction() {
  const [state, setState] = useState<ActionState>(NONE);
  const run = useCallback(
    async (
      f: (step: (s: string) => void, tx: (label: string, hash: string) => void) => Promise<string | void>,
    ): Promise<boolean> => {
      setState({ busy: true, status: 'Starting…', error: '', notReady: false, txs: [] });
      const step = (status: string) => setState((s) => ({ ...s, status }));
      const tx = (label: string, hash: string) => setState((s) => ({ ...s, txs: [...s.txs, { label, hash }] }));
      try {
        const done = await f(step, tx);
        setState((s) => ({ ...s, busy: false, status: done || 'Done.' }));
        return true;
      } catch (e) {
        const err = e as { shortMessage?: string; details?: string; message?: string };
        const msg = err.shortMessage ?? err.message ?? String(e);
        setState((s) => ({
          ...s,
          busy: false,
          status: '',
          error: msg.split('\n')[0],
          notReady: e instanceof NotReadyError,
        }));
        return false;
      }
    },
    [],
  );
  return { ...state, run };
}
