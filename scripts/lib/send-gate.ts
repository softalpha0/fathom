/** For viem's http(url, { fetchFn }): refuses to broadcast once `maySend` says no. Reads still go through. */
// Checked as the signed transaction leaves: preparing one can take long enough for the answer to change.
export const sendGate =
  (maySend: () => boolean, fetchFn: typeof fetch = fetch): typeof fetch =>
  (input, init) =>
    typeof init?.body === 'string' && init.body.includes('eth_sendRawTransaction') && !maySend()
      ? Promise.reject(new Error('not sent: this wallet may not send any more'))
      : fetchFn(input, init);
