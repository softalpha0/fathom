// The site's "not ready yet" message (web/lib/not-ready.ts): shown for that one relayer error and for nothing else.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { NotEntitledError, RelayerRequestFailedError } from '@zama-fhe/sdk';

import { isNotReady, NotReadyError } from '../web/lib/not-ready.ts';

// Word for word what the relayer answered on BSC testnet on 24 Dec 2026.
const REAL =
  'User decryption: Relayer API error [readiness_check_timed_out]: Ciphertext not ready for decryption on the gateway chain';
const relayer = (label: string, text: string) =>
  new RelayerRequestFailedError(`User decryption: Relayer API error [${label}]: ${text}`, 503);

void describe('decrypting a value that is not ready yet', () => {
  void it('recognises the real error, on its own or wrapped', () => {
    assert.equal(isNotReady(new RelayerRequestFailedError(REAL, 503)), true);
    assert.equal(isNotReady(relayer('not_ready_for_decryption', 'Ciphertext not ready')), true);
    assert.equal(isNotReady(new Error('decryption failed', { cause: new Error(REAL) })), true);
  });

  void it('leaves every other failure alone', () => {
    for (const e of [
      relayer('response_timed_out', 'Response timed out'),
      relayer('rate_limited', 'Too many requests'),
      relayer('protocol_paused', 'The protocol is paused'),
      relayer('gateway_not_reachable', 'Gateway not reachable'),
      relayer('not_allowed_on_host_acl', 'Not allowed on the host ACL'),
      new NotEntitledError({ encryptedValue: '0x01', contractAddress: '0x02', account: '0x03' }),
      new Error('User rejected the request.'),
      new Error('the value is not ready'),
      new Error('Failed to fetch'),
      'readiness_check_timed_out',
      undefined,
      null,
    ])
      assert.equal(isNotReady(e), false, String(e));
  });

  void it('does not loop on an error that is its own cause', () => {
    const e = new Error('loop');
    e.cause = e;
    assert.equal(isNotReady(e), false);
  });

  void it('says what the owner asked for, without the raw error', () => {
    const tail = " is safe on chain. Zama's testnet is slow to decrypt new values right now. Try again later.";
    assert.equal(new NotReadyError('order', new Error(REAL)).message, `Your order${tail}`);
    assert.equal(new NotReadyError('balance', new Error(REAL)).message, `Your balance${tail}`);
  });
});
