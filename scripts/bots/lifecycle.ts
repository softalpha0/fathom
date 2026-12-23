// Clean shutdown. On SIGTERM (Railway, before a redeploy) or Ctrl+C the bot finishes the transaction it is waiting
// for, starts no other, and leaves its loop.

export class Stopping extends Error {
  constructor(why = 'the bot is stopping') {
    super(why);
  }
}

export function lifecycle(onStop: (signal: string) => void = () => undefined) {
  let stopping = false;
  let wake: () => void = () => undefined;
  const stop = (signal = 'stop') => {
    if (stopping) return;
    stopping = true;
    onStop(signal);
    wake();
  };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);

  return {
    stop,
    stopping: () => stopping,
    /** Ends early when the bot is told to stop. */
    sleep: (ms: number) =>
      new Promise<void>((resolve) => {
        if (stopping) {
          resolve();
          return;
        }
        const timer = setTimeout(resolve, ms);
        wake = () => {
          clearTimeout(timer);
          resolve();
        };
      }),
    /** Wraps the function that sends a transaction: a started one runs to its end, a new one is refused. */
    guard:
      <A extends unknown[], R>(send: (...args: A) => Promise<R>, mayRun: () => boolean = () => true) =>
      async (...args: A): Promise<R> => {
        if (stopping) throw new Stopping();
        if (!mayRun()) throw new Stopping('this copy of the bot no longer holds the lock');
        return send(...args);
      },
  };
}
export type Lifecycle = ReturnType<typeof lifecycle>;
