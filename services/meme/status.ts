// GET /status of the service. Read-only: it takes no input, starts nothing, and answers only the fields below, never
// an error text, a setting or a key.
import { createServer } from 'node:http';

export const SERVICE = 'fathom-meme-service';

export interface MemeReport {
  service: typeof SERVICE;
  /** waiting: another copy may still be running, so this one sends nothing yet. */
  state: 'waiting' | 'starting' | 'online' | 'stopping';
  /** Random per start; tells one copy from another. */
  instance: string;
  commit: string | null;
  address: string;
  now: string;
  startedAt: string;
  /** The last round in which nothing failed. Older than about 3 minutes: not online, whatever `state` says. */
  lastPollAt: string | null;
  lastUpdate: { at: string } | null;
  lastSettled: { batch: string; at: string } | null;
  lastOrder: { batch: string; at: string } | null;
  /** False: too little tBNB, so it only calls update(). Null until the first reading. */
  hasGas: boolean | null;
  /** Can it read its own balances? `failing` stops top-ups only. Null until the first try. */
  decryption: 'ok' | 'failing' | null;
  usage: { rssMb: number; cpuSeconds: number };
}
export type Live = Omit<MemeReport, 'now' | 'usage'>;

export const newLive = (address: string, instance: string, commit: string | null = null): Live => ({
  service: SERVICE,
  state: 'waiting',
  instance,
  commit,
  address,
  startedAt: new Date().toISOString(),
  lastPollAt: null,
  lastUpdate: null,
  lastSettled: null,
  lastOrder: null,
  hasGas: null,
  decryption: null,
});

const report = (l: Live): MemeReport => {
  const cpu = process.cpuUsage();
  return {
    service: l.service,
    state: l.state,
    instance: l.instance,
    commit: l.commit,
    address: l.address,
    now: new Date().toISOString(),
    startedAt: l.startedAt,
    lastPollAt: l.lastPollAt,
    lastUpdate: l.lastUpdate,
    lastSettled: l.lastSettled,
    lastOrder: l.lastOrder,
    hasGas: l.hasGas,
    decryption: l.decryption,
    usage: {
      rssMb: Math.round(process.memoryUsage().rss / 1e6),
      cpuSeconds: Math.round((cpu.user + cpu.system) / 1e6),
    },
  };
};

export function serveStatus(live: Live, port: number) {
  const server = createServer((req, res) => {
    // Any site may read it: the answer is public, and no cookie or login is involved.
    res.setHeader('access-control-allow-origin', '*');
    res.setHeader('cache-control', 'no-store');
    res.setHeader('x-content-type-options', 'nosniff');
    const found = (req.url ?? '').split('?')[0] === '/status';
    if (!found || (req.method !== 'GET' && req.method !== 'HEAD')) {
      if (found) res.setHeader('allow', 'GET, HEAD');
      res.writeHead(found ? 405 : 404).end();
      return;
    }
    res
      .writeHead(200, { 'content-type': 'application/json' })
      .end(req.method === 'HEAD' ? undefined : JSON.stringify(report(live)));
  });
  return new Promise<typeof server>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '::', () => {
      resolve(server);
    });
  });
}
