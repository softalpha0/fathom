// Browser-side encryption and user decryption with the Zama SDK (@zama-fhe/sdk 3.9.2, web relayer).
// Encryption runs locally; the inputs leave the browser only as ciphertext and a proof. Decryption uses an EIP-712
// permit the wallet signs once; the cleartext comes back to this browser only.
import type { ZamaSDK } from '@zama-fhe/sdk';
import type { Address, Hex } from 'viem';

import { isNotReady, NotReadyError } from './not-ready';

export const ZERO_HANDLE = `0x${'0'.repeat(64)}` as Hex;

/** Shown for the whole of a decryption. The SDK does not say when the wallet has signed, so it is true before and after. */
export const DECRYPTING =
  "Sign in your wallet if it asks. Zama's testnet then decrypts your value, which can take up to two minutes.";

export async function encryptValues(
  sdk: ZamaSDK,
  contractAddress: Address,
  userAddress: Address,
  values: { value: bigint; type: 'euint64' | 'euint8' }[],
) {
  const { encryptedValues, inputProof } = await sdk.encrypt({ values, contractAddress, userAddress });
  return { handles: encryptedValues as Hex[], inputProof: inputProof as Hex };
}

/**
 * Decrypts handles this wallet may read. A zero handle (never written) is 0. Throws NotReadyError, worded for `what`,
 * if Zama's testnet has not processed a value yet; any other failure is thrown as it is.
 */
export async function decryptHandles(
  sdk: ZamaSDK,
  what: 'order' | 'balance',
  items: { handle: Hex; contract: Address }[],
) {
  const live = items.filter((i) => BigInt(i.handle) !== 0n);
  const out = new Map<Hex, bigint>();
  for (const i of items) if (BigInt(i.handle) === 0n) out.set(i.handle, 0n);
  if (live.length === 0) return out;
  const clear = await sdk.decryption
    .decryptValues(live.map((i) => ({ encryptedValue: i.handle, contractAddress: i.contract })))
    .catch((e: unknown) => {
      throw isNotReady(e) ? new NotReadyError(what, e) : e;
    });
  for (const i of live) out.set(i.handle, BigInt(clear[i.handle] as bigint | number | boolean));
  return out;
}
