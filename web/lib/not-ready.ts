// Zama's relayer can only decrypt a value once its testnet has processed it. When that takes too long, the SDK throws
// an error whose text carries one of these labels, in square brackets, e.g. "Relayer API error
// [readiness_check_timed_out]: Ciphertext not ready for decryption on the gateway chain" (@fhevm/sdk 0.13.9,
// relayer/module/guards). Every other failure has another label, or none.
const LABELS = /\[(readiness_check_timed_out|not_ready_for_decryption)\]/;

/** True only for "this value is not ready to decrypt yet", in the error or in one it wraps. */
export function isNotReady(e: unknown): boolean {
  for (
    let x = e, depth = 0;
    typeof x === 'object' && x !== null && depth < 10;
    x = (x as { cause?: unknown }).cause, depth++
  ) {
    if (LABELS.test(String((x as { message?: unknown }).message))) return true;
  }
  return false;
}

/** Shown as it is, with a link to the recorded order, instead of the SDK's error. */
export class NotReadyError extends Error {
  constructor(what: 'order' | 'balance', cause: unknown) {
    super(`Your ${what} is safe on chain. Zama's testnet is slow to decrypt new values right now. Try again later.`, {
      cause,
    });
    this.name = 'NotReadyError';
  }
}
