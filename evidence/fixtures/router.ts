// What a PancakeSwap V2 router swap says in its calldata, for both kinds of swap. Used by evidence/two-traders.ts,
// which picks the case shown on the site, and by evidence/verify.ts, which re-checks it.
import type { Address, Hex } from 'viem';
import { decodeFunctionData, parseAbi } from 'viem';

const routerAbi = parseAbi([
  // Exact input: the trader fixes what they pay and sets a minimum to receive.
  'function swapExactTokensForTokens(uint256 amountIn, uint256 amountOutMin, address[] path, address to, uint256 deadline)',
  'function swapExactTokensForTokensSupportingFeeOnTransferTokens(uint256 amountIn, uint256 amountOutMin, address[] path, address to, uint256 deadline)',
  'function swapExactETHForTokens(uint256 amountOutMin, address[] path, address to, uint256 deadline) payable',
  'function swapExactETHForTokensSupportingFeeOnTransferTokens(uint256 amountOutMin, address[] path, address to, uint256 deadline) payable',
  'function swapExactTokensForETH(uint256 amountIn, uint256 amountOutMin, address[] path, address to, uint256 deadline)',
  'function swapExactTokensForETHSupportingFeeOnTransferTokens(uint256 amountIn, uint256 amountOutMin, address[] path, address to, uint256 deadline)',
  // Exact output: the trader fixes what they receive and sets a maximum to pay.
  'function swapTokensForExactTokens(uint256 amountOut, uint256 amountInMax, address[] path, address to, uint256 deadline)',
  'function swapTokensForExactETH(uint256 amountOut, uint256 amountInMax, address[] path, address to, uint256 deadline)',
  'function swapETHForExactTokens(uint256 amountOut, address[] path, address to, uint256 deadline) payable',
]);

export interface RouterSwap {
  function: string;
  kind: 'exact-input' | 'exact-output';
  /** What the trader fixed: the amount paid (exact input) or received (exact output). */
  fixed: bigint;
  /** What the trader left open, and how far: the minimum to receive, or the maximum to pay. */
  limit: bigint;
  path: readonly Address[];
  deadline: bigint;
}

/** Throws if the calldata is not one of the router's swap functions. `value` is the BNB sent with the call. */
export function decodeRouterSwap(data: Hex, value: bigint): RouterSwap {
  const d = decodeFunctionData({ abi: routerAbi, data });
  switch (d.functionName) {
    case 'swapExactETHForTokens':
    case 'swapExactETHForTokensSupportingFeeOnTransferTokens': {
      const [limit, path, , deadline] = d.args;
      return { function: d.functionName, kind: 'exact-input', fixed: value, limit, path, deadline };
    }
    case 'swapETHForExactTokens': {
      const [fixed, path, , deadline] = d.args;
      return { function: d.functionName, kind: 'exact-output', fixed, limit: value, path, deadline };
    }
    default: {
      const [fixed, limit, path, , deadline] = d.args;
      const kind = d.functionName.startsWith('swapExact') ? 'exact-input' : 'exact-output';
      return { function: d.functionName, kind, fixed, limit, path, deadline };
    }
  }
}

/** PancakeSwap V2: what `amountIn` buys at these reserves, after the 0.25% fee. */
export const amountOutFor = (amountIn: bigint, reserveIn: bigint, reserveOut: bigint) =>
  (amountIn * 9975n * reserveOut) / (reserveIn * 10000n + amountIn * 9975n);

/** PancakeSwap V2: what `amountOut` costs at these reserves, with the 0.25% fee. */
export const amountInFor = (amountOut: bigint, reserveIn: bigint, reserveOut: bigint) =>
  (reserveIn * amountOut * 10000n) / ((reserveOut - amountOut) * 9975n) + 1n;
