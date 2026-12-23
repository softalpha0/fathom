// What the forms on the Trade page start with. Someone who accepts all of it must get the order they see, not one
// that shrank for lack of funds: test/FathomMarket.ts deposits and orders exactly this.
export const DEFAULT_DEPOSIT = { base: '2', quote: '2000' };
export const DEFAULT_DEPOSIT_ASSET: keyof typeof DEFAULT_DEPOSIT = 'quote'; // a buy pays with it
export const DEFAULT_ORDER = { isBuy: true, size: '0.1' };
/** The ladder index the limit starts on: the tick nearest the feed when the batch's ladder was set. */
export const midTick = (numTicks: number) => Math.floor(numTicks / 2);
