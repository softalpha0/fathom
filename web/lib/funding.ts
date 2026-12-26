// What a page can say about an encrypted balance before an order. No page logic here, so test/meme/Page.ts can check it.

/**
 * checking: not read yet.
 * never: the vault holds no value at all for this wallet and token, so an order would lock nothing. Public.
 * short: decrypted by its owner on this page, and it does not cover the smallest order.
 * unknown: there is an encrypted value. It can be zero, and only its owner can find out, by decrypting it.
 * enough: decrypted on this page, and it covers at least the smallest order.
 */
export type Funding = 'checking' | 'never' | 'short' | 'unknown' | 'enough';

export function fundingOf(b: {
  /** What the vault returns for this wallet and token. */
  handle?: string;
  /** This page saw a deposit confirmed. The RPC node that answers may still be a block behind. */
  deposited?: boolean;
  /** The value of this very handle, if it was decrypted. */
  clear?: bigint;
  /** What the smallest order locks. */
  least: bigint;
}): Funding {
  if (b.handle === undefined) return 'checking';
  if (BigInt(b.handle) === 0n) return b.deposited ? 'unknown' : 'never';
  if (b.clear === undefined) return 'unknown';
  return b.clear < b.least ? 'short' : 'enough';
}

/** A buy locks its size at the top price of the ladder, in the quote token. A sell locks its size, in the base token. */
export const paysWith = (isBuy: boolean) => (isBuy ? 'quote' : 'base');
export const locks = (isBuy: boolean, size: bigint, top: bigint) => (isBuy ? size * top : size);

/**
 * Why a decrypted order has size 0. The market locks what the balance covers, and the size is 0 if that is below the
 * smallest order: nothing locked means that the balance was empty.
 */
export function zeroSize(o: { size: bigint; locked: bigint }): 'empty' | 'small' | undefined {
  if (o.size !== 0n) return undefined;
  return o.locked === 0n ? 'empty' : 'small';
}
