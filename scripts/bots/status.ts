// GET /status: what the bot is doing, for the site, `pnpm health` and Railway's health check. Read-only: it takes no
// input, starts nothing, and answers only the fields of BotReport, never an error text, a setting or a key.
import { createServer } from 'node:http';

import type { BotReport } from '../../web/lib/bot-status.ts';

type Live = Omit<BotReport, 'now' | 'usage'>;

export function serveStatus(live: Live, port: number) {
  const body = (): BotReport => {
    const cpu = process.cpuUsage();
    return {
      service: live.service,
      state: live.state,
      instance: live.instance,
      commit: live.commit,
      address: live.address,
      now: new Date().toISOString(),
      startedAt: live.startedAt,
      lastPollAt: live.lastPollAt,
      lastSettled: live.lastSettled,
      lastOrder: live.lastOrder,
      hasGas: live.hasGas,
      balanceReadAt: live.balanceReadAt,
      usage: {
        rssMb: Math.round(process.memoryUsage().rss / 1e6),
        peakRssMb: Math.round((process.resourceUsage().maxRSS * 1024) / 1e6),
        cpuSeconds: Math.round((cpu.user + cpu.system) / 1e6),
      },
    };
  };
  const server = createServer((req, res) => {
    // Any site may read it: the answer is public, and no cookie or login is involved.
    res.setHeader('access-control-allow-origin', '*');
    res.setHeader('cache-control', 'no-store');
    res.setHeader('x-content-type-options', 'nosniff');
    const found = (req.url ?? '').split('?')[0] === '/status';
    if (!found || (req.method !== 'GET' && req.method !== 'HEAD')) {
      if (found) res.setHeader('allow', 'GET, HEAD');
      res.writeHead(found ? 405 : 410).end();
      return;
    }
    res
      .writeHead(200, { 'content-type': 'application/json' })
      .end(req.method === 'HEAD' ? undefined : JSON.stringify(body()));
  });
  return new Promise<typeof server>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '::', () => {
      resolve(server);
    });
  });
}
