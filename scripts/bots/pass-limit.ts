// How long a GitHub or local run may act on one answer from /status.
//
// Such a run asks before every pass whether the always-on bot is up. The answer goes stale, so it is good only for a
// limited time, counted from before the question was asked:
//   - after SEND_MS nothing more is sent, not even a transaction that was already being prepared;
//   - after PASS_MS the process exits, whatever it is waiting for. The time between is for confirming what was sent.
// So once the always-on bot's /status is public, every other bot is gone PASS_MS later. The always-on bot waits that
// long and START_MARGIN_MS more, which also covers Railway's network taking a moment to show the new address everywhere.
export const SEND_MS = 3 * 60_000;
export const PASS_MS = 5 * 60_000;
export const START_MARGIN_MS = 2 * 60_000;
export const OTHER_BOT_MAX_MS = PASS_MS + START_MARGIN_MS;

export interface PassLimit {
  /** A new pass. `askedAt`: the time just before /status was asked and said that no always-on bot is there. */
  start: (askedAt: number) => void;
  maySend: () => boolean;
}

/** `expired` must end the process. */
export function passLimit(expired: () => void, sendMs = SEND_MS, passMs = PASS_MS): PassLimit {
  let since = -Infinity; // nothing may be sent before the first start()
  let timer: ReturnType<typeof setTimeout> | undefined;
  return {
    start: (askedAt) => {
      since = askedAt;
      clearTimeout(timer);
      timer = setTimeout(expired, Math.max(0, askedAt + passMs - Date.now()));
    },
    maySend: () => Date.now() - since < sendMs,
  };
}
