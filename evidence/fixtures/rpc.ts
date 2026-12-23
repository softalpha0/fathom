// Public RPC selection shared by the fixtures and verify: try each in order, use the first that answers the
// expected chain id and passes `ok` (for example: serves old receipts, or a log range).

/** Public BSC mainnet RPCs for receipts and reads (verify). */
export const MAINNET_RPCS = [
  'https://bsc-rpc.publicnode.com',
  'https://bsc-dataseed.bnbchain.org',
  'https://bsc-dataseed1.defibit.io',
  'https://bsc-dataseed1.ninicoin.io',
];

/** Public BSC mainnet RPC that serves eth_getLogs over all addresses for day-old blocks, checked 2026-12-22. */
// 22 Dec 2026: 1rpc.io now answers "usage limit for your current plan" and fastnode keeps recent blocks only; blockrazor
// serves day-old logs without a key, 25 blocks a call.
export const MAINNET_LOG_RPCS = ['https://bsc.blockrazor.xyz'];

export async function rpcCall(url: string, method: string, params: unknown[]): Promise<unknown> {
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      signal: AbortSignal.timeout(20_000),
    });
    return ((await res.json()) as { result?: unknown }).result;
  } catch {
    return undefined;
  }
}

export async function pickRpc(
  urls: string[],
  chainId: string,
  ok: (url: string) => Promise<boolean> = () => Promise.resolve(true),
): Promise<string> {
  for (const u of urls) {
    const id = await rpcCall(u, 'eth_chainId', []);
    if (id !== chainId) {
      console.log(`RPC ${u}: ${id ? `chain ${JSON.stringify(id)}` : 'unreachable'}, trying the next`);
      continue;
    }
    try {
      if (await ok(u)) return u;
    } catch (e) {
      console.log(`RPC ${u}: ${(e as Error).message.split('\n')[0]}, trying the next`);
    }
  }
  throw new Error(`No RPC answered as chain ${chainId} with what is needed.`);
}
