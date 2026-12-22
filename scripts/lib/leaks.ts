// Looks for plain numbers in public chain data (calldata, logs, getter results, storage words).
// Used by attacks 11 and 12 on the mock and on testnet, and by `pnpm verify`.
import type { Hex } from 'viem';
import { decodeFunctionData, parseAbi } from 'viem';

export interface Needle {
  name: string;
  value: bigint;
  /** uint64 values are searched as a 32-byte ABI word and as 8 big-endian bytes; uint8 as a 32-byte word only. */
  kind: 'uint64' | 'uint8';
}
export interface Haystack {
  where: string;
  hex: string;
}
export interface Hit {
  needle: string;
  where: string;
  encoding: string;
}

const strip = (h: string) => h.replace(/^0x/i, '').toLowerCase();
export const word = (v: bigint) => v.toString(16).padStart(64, '0');
export const bigEndian = (v: bigint, bytes: number) => v.toString(16).padStart(bytes * 2, '0');

/** Every place a needle's encodings appear in the haystacks. An empty result means none leaked. */
export function findPlain(haystacks: Haystack[], needles: Needle[]): Hit[] {
  const hits: Hit[] = [];
  for (const n of needles) {
    const encodings: [string, string][] = [['32-byte word', word(n.value)]];
    if (n.kind === 'uint64') encodings.push(['8 bytes', bigEndian(n.value, 8)]);
    for (const h of haystacks) {
      const hex = strip(h.hex);
      for (const [encoding, e] of encodings) {
        // Only at byte boundaries: an odd offset is not a real encoding.
        for (let i = hex.indexOf(e); i >= 0; i = hex.indexOf(e, i + 1)) {
          if (i % 2 === 0) {
            hits.push({ needle: n.name, where: h.where, encoding });
            break;
          }
        }
      }
    }
  }
  return hits;
}

export const placeOrderAbi = parseAbi([
  'function placeOrder(bool isBuy, bytes32 size, bytes32 limit, bytes inputProof) returns (uint256)',
]);

/** Decodes FathomMarket.placeOrder calldata. Size and limit are 32-byte handles; the proof is opaque bytes. */
export function decodePlaceOrder(data: Hex) {
  const { args } = decodeFunctionData({ abi: placeOrderAbi, data });
  const [isBuy, size, limit, inputProof] = args;
  return { isBuy, size, limit, inputProof };
}

/**
 * A ciphertext handle: 32 bytes with the chain id in bytes 22 to 29, the value type in byte 30 and the handle
 * version in byte 31 (FHEVMExecutor._appendMetadataToPrehandle in @fhevm/host-contracts 0.14.2). A plain number
 * encoded as an ABI word would have zeros there instead.
 */
export function looksLikeHandle(h: Hex, chainId: number): boolean {
  const hex = strip(h);
  if (hex.length !== 64) return false;
  // bytes 22..29 (0-based) are the chain id, big-endian.
  return BigInt('0x' + hex.slice(44, 60)) === BigInt(chainId);
}
