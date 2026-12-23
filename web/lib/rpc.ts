// BSC testnet RPC with a fallback, shared by the web app and the scripts (no imports, so either can load it).
//
// BNB Chain's endpoint listens on port 8545, which some networks block. A blocked port usually does not refuse the
// connection, it never answers, so each try has its own time limit and the first RPC that answers is kept for the
// calls that follow. Only transport failures (no answer, HTTP 429 or 5xx) move to the next RPC: a JSON-RPC error such
// as a revert is an answer and is returned as it is.
export const PRIMARY_RPC = 'https://data-seed-prebsc-1-s1.bnbchain.org:8545';
export const FALLBACK_RPC = 'https://bsc-testnet-rpc.publicnode.com';

export interface RpcFallback {
  /** For viem's http(url, { fetchFn }). The URL viem passes is ignored: the list decides. */
  fetchFn: typeof fetch;
  /** The RPCs, the one in use first. */
  ordered: () => string[];
}

export function rpcFallback(primary: string, tryMs = 5_000, second = FALLBACK_RPC): RpcFallback {
  const urls = [...new Set([primary, second])];
  let current = 0;

  /** One try. The time limit covers the wait for the response headers; the caller's own signal still applies. */
  async function attempt(url: string, init?: RequestInit): Promise<Response> {
    const controller = new AbortController();
    const outer = init?.signal;
    const abort = () => controller.abort(outer?.reason);
    if (outer?.aborted) abort();
    outer?.addEventListener('abort', abort, { once: true });
    const timer = setTimeout(() => controller.abort(new Error(`no answer from ${url} in ${tryMs} ms`)), tryMs);
    try {
      return await fetch(url, { ...init, signal: controller.signal });
    } finally {
      clearTimeout(timer);
    }
  }

  const fetchFn: typeof fetch = async (_input, init) => {
    const first = current;
    let failure: unknown;
    let refused: Response | undefined;
    for (let k = 0; k < urls.length; k++) {
      const i = (first + k) % urls.length;
      try {
        const res = await attempt(urls[i], init);
        if (res.status !== 429 && res.status < 500) {
          if (k > 0) current = i;
          return res;
        }
        refused = res;
      } catch (e) {
        if (init?.signal?.aborted) throw e;
        failure = e;
      }
    }
    if (refused) return refused;
    throw failure;
  };

  return { fetchFn, ordered: () => urls.map((_, k) => urls[(current + k) % urls.length]) };
}
