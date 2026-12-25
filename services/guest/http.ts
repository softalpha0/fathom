// The guest service's public side:
//   GET  /status          counts only: no visitor and no wallet
//   POST /puzzle          { address } -> a puzzle for this wallet address
//   POST /guest           { address, challenge, answer } -> sent, sending, or refused and why
//   POST /address-check   { address } -> does Railway report this internet address for me? Off unless a setting says so
// Nothing here writes an address, a request or an error to the log.
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';

import { isAddress, type Hex } from 'viem';

import { GUEST_SERVICE, type GuestAnswer, type GuestReport } from '../../web/lib/guest-status.ts';
import { REQUESTS_PER_MINUTE } from './config.ts';
import type { Guests } from './guests.ts';
import { newPuzzle, solved } from './puzzle.ts';
import type { Settings } from './settings.ts';
import { hashNetwork, networkOf } from './visitor.ts';

interface Options {
  /** Undefined until this copy may work: it then answers /status only. */
  guests: () => Guests | undefined;
  state: () => GuestReport['state'];
  settings: Settings;
  secret: string;
  commit: string | null;
  bits?: number;
  clock?: () => number;
}

async function body(req: IncomingMessage): Promise<Record<string, unknown> | undefined> {
  let text = '';
  for await (const chunk of req) {
    text += String(chunk);
    if (text.length > 1_000) return undefined;
  }
  try {
    const json = JSON.parse(text) as unknown;
    return typeof json === 'object' && json !== null ? (json as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

export function serve(o: Options, port: number, host = '::') {
  const clock = o.clock ?? Date.now;
  /** Requests in this minute, by hashed network. In memory only, and forgotten each minute. */
  let minute = 0;
  let seen = new Map<string, number>();
  const tooFast = (network: string) => {
    const now = Math.floor(clock() / 60_000);
    if (now !== minute) {
      minute = now;
      seen = new Map();
    }
    const n = (seen.get(network) ?? 0) + 1;
    seen.set(network, n);
    return n > REQUESTS_PER_MINUTE;
  };

  const status = (): GuestReport => ({
    service: GUEST_SERVICE,
    state: o.state(),
    commit: o.commit,
    now: new Date(clock()).toISOString(),
    ...(o.guests()?.counts() ?? { on: o.settings.on, guestsToday: 0, guestsLeftToday: 0, guestsBalanceCanPay: null }),
  });

  async function post(path: string, req: IncomingMessage): Promise<[number, unknown]> {
    const no = (code: number, why: Extract<GuestAnswer, { state: 'refused' }>['why']): [number, GuestAnswer] => [
      code,
      { state: 'refused', why },
    ];
    const input = await body(req);
    const network = networkOf(req.headers['x-real-ip']);
    if (path === '/address-check') {
      if (!o.settings.addressCheck) return [404, { error: 'not found' }];
      const asked = typeof input?.address === 'string' ? networkOf(input.address) : undefined;
      return [200, { reported: network !== undefined, same: network !== undefined && network === asked }];
    }
    if (typeof input?.address !== 'string' || !isAddress(input.address, { strict: false })) return no(400, 'invalid');
    const guests = o.guests();
    if (!guests || !network) return no(503, 'unavailable');
    const visitor = hashNetwork(o.secret, network);
    if (tooFast(visitor)) return no(429, 'busy');
    const address = input.address.toLowerCase() as Hex;
    // Already paid, or being paid: say so, whatever the limits are now.
    const known = guests.known(address);
    if (known) return [200, known];
    const why = guests.limit(visitor);
    if (why) return no(200, why);
    if (path === '/puzzle') return [200, newPuzzle(o.secret, address, clock(), o.bits)];
    if (!solved(o.secret, address, input.challenge, input.answer, clock(), o.bits)) return no(200, 'puzzle');
    return [200, await guests.ask(address, visitor)];
  }

  async function handle(req: IncomingMessage, res: ServerResponse) {
    const path = (req.url ?? '').split('?')[0];
    const reply = (code: number, json: unknown) => {
      if (res.headersSent) return;
      res
        .writeHead(code, { 'content-type': 'application/json' })
        .end(req.method === 'HEAD' ? undefined : JSON.stringify(json));
    };
    // Any site may ask: there is no cookie or login, and the limits do not depend on the page.
    res.setHeader('access-control-allow-origin', '*');
    res.setHeader('cache-control', 'no-store');
    res.setHeader('x-content-type-options', 'nosniff');
    const allowed = path === '/status' ? ['GET', 'HEAD'] : ['POST'];
    if (!['/status', '/puzzle', '/guest', '/address-check'].includes(path)) {
      reply(404, { error: 'not found' });
    } else if (req.method === 'OPTIONS') {
      res
        .writeHead(204, {
          'access-control-allow-methods': allowed.join(', '),
          'access-control-allow-headers': 'content-type',
          'access-control-max-age': '600',
        })
        .end();
    } else if (!allowed.includes(req.method ?? '')) {
      res.setHeader('allow', allowed.join(', '));
      reply(405, { error: 'method not allowed' });
    } else if (path === '/status') reply(200, status());
    else reply(...(await post(path, req)));
  }

  const server = createServer({ requestTimeout: 15_000, headersTimeout: 10_000 }, (req, res) => {
    handle(req, res).catch(() => {
      if (!res.headersSent) res.writeHead(500, { 'content-type': 'application/json' });
      res.end('{"state":"refused","why":"unavailable"}');
    });
  });
  return new Promise<typeof server>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      resolve(server);
    });
  });
}
