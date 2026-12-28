// A limit goes to the contract as a step on the batch's price ladder, not as a price. The batch's first order fixes that
// ladder at the feed price of its own block. So if the feed moves on the way, the same step means another price: order
// 83 was placed at $460 and landed at $462. The live contracts are final, so the page checks twice: just before it
// sends, and after the order landed. No imports here, so test/OrderLimit.ts can run it.

/** What both checks need from a batch. */
interface Prices {
  /** Undefined: the contract gives no ladder now, for the reason in `ladderError`. */
  ladder?: { prices: readonly bigint[] };
  ladderError?: string;
}

/**
 * Sends an order only if its step still means the price the visitor chose. Encrypting takes seconds, so the ladder is
 * read before it, to find the step, and again after it. If the price moved, this throws and `send` is never called.
 * What is left is the time from the second look to the order's block, with the wallet's own question in it.
 */
export async function sendAtPrice<B extends Prices, E, R>(o: {
  price: bigint;
  /** The batch taking orders now, read from the chain. */
  read: () => Promise<B>;
  /** Throws if this batch cannot take the order. */
  check?: (batch: B) => Promise<void>;
  encrypt: (step: number) => Promise<E>;
  send: (encrypted: E, batch: B) => Promise<R>;
  /** A price as the page shows it. */
  show: (price: bigint) => string;
}): Promise<{ step: number; sent: R }> {
  const before = await o.read();
  await o.check?.(before);
  const step = before.ladder?.prices.indexOf(o.price) ?? -1;
  if (step < 0)
    throw new Error(
      before.ladderError ??
        `The prices moved, and ${o.show(o.price)} is not on the price ladder now, so nothing was sent. Pick a price again.`,
    );
  const encrypted = await o.encrypt(step);
  const after = await o.read();
  await o.check?.(after);
  const now = after.ladder?.prices[step];
  if (now === undefined) throw new Error(`Nothing was sent. ${after.ladderError ?? 'There is no price ladder now.'}`);
  if (now !== o.price)
    throw new Error(
      `The prices moved while your order was being encrypted, so nothing was sent: your limit would have become ${o.show(now)} instead of ${o.show(o.price)}. Check the price and place it again.`,
    );
  return { step, sent: await o.send(encrypted, after) };
}

/** An order this page sent: its limit, and the ladder of its batch if it could be read. */
export interface Placed {
  id: bigint;
  step: number;
  /** The limit the visitor chose. */
  price: bigint;
  /** The batch's ladder in the block the order landed in. From then on it is fixed. */
  prices?: readonly bigint[];
}

/** The limit the order really has, if it is not the one that was chosen. */
export function movedLimit(o: Pick<Placed, 'step' | 'price' | 'prices'> | undefined): bigint | undefined {
  const real = o?.prices?.[o.step];
  return real === o?.price ? undefined : real;
}
