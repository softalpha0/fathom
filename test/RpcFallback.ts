// The RPC fallback of the web app and pnpm health (web/lib/rpc.ts), against local servers.
import assert from 'node:assert/strict';
import type { RequestListener, Server } from 'node:http';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, describe, it } from 'node:test';

import { rpcFallback } from '../web/lib/rpc.ts';

const servers: Server[] = [];
async function serve(answer: RequestListener) {
  const seen = { calls: 0, url: '' };
  const server = createServer((req, res) => {
    seen.calls++;
    answer(req, res);
  });
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  seen.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return seen;
}
const ok = (text: string): RequestListener => {
  return (_req, res) => res.end(text);
};
const silent: RequestListener = () => undefined; // accepts the connection and never answers, like a blocked port
const post = { method: 'POST', body: '{}' };

void describe('RPC fallback', function () {
  after(() => {
    for (const s of servers) {
      s.closeAllConnections();
      s.close();
    }
  });

  void it('uses the first RPC only, while it answers', async function () {
    const [a, b] = [await serve(ok('first')), await serve(ok('second'))];
    const rpc = rpcFallback(a.url, 10_000, b.url);
    assert.equal(await (await rpc.fetchFn(a.url, post)).text(), 'first');
    assert.equal(b.calls, 0);
  });

  void it('moves on when the first never answers, and stays with the one that did', async function () {
    const [a, b] = [await serve(silent), await serve(ok('second'))];
    const rpc = rpcFallback(a.url, 3_000, b.url);
    for (let i = 0; i < 3; i++) assert.equal(await (await rpc.fetchFn(a.url, post)).text(), 'second');
    assert.equal(a.calls, 1);
    assert.equal(b.calls, 3);
    assert.deepEqual(rpc.ordered(), [b.url, a.url]);
  });

  void it('moves on after HTTP 429, and returns a JSON-RPC error as an answer', async function () {
    const busy = await serve((_req, res) => res.writeHead(429).end());
    const reverted = await serve(ok('{"error":{"code":3,"message":"execution reverted"}}'));
    const rpc = rpcFallback(busy.url, 10_000, reverted.url);
    assert.match(await (await rpc.fetchFn(busy.url, post)).text(), /reverted/);
    const direct = rpcFallback(reverted.url, 10_000, busy.url);
    await direct.fetchFn(reverted.url, post);
    assert.equal(busy.calls, 1);
  });

  void it('fails when no RPC answers', async function () {
    const [a, b] = [await serve(silent), await serve(silent)];
    await assert.rejects(rpcFallback(a.url, 100, b.url).fetchFn(a.url, post));
  });
});
