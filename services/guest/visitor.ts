// Who is asking? Only a keyed hash of the internet address is ever kept, and it is never logged.
//
// Railway's edge sets X-Real-IP and replaces a copy the visitor sent (docs/GUEST_WALLET.md has the sources). The
// address of the connection itself is Railway's own proxy, so without a usable X-Real-IP nobody is paid.
import { createHmac } from 'node:crypto';
import { BlockList, isIP } from 'node:net';

const notPublic = new BlockList();
for (const [net, bits] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.168.0.0', 16],
] as const)
  notPublic.addSubnet(net, bits, 'ipv4');
for (const [net, bits] of [
  ['::', 127],
  ['fc00::', 7],
  ['fe80::', 10],
] as const)
  notPublic.addSubnet(net, bits, 'ipv6');

/** The eight groups of an IPv6 address, as numbers. */
function groups(ip: string): number[] {
  const text = ip
    .split('%')[0]
    .replace(/(\d+)\.(\d+)\.(\d+)\.(\d+)$/, (_, a, b, c, d) =>
      [Number(a) * 256 + Number(b), Number(c) * 256 + Number(d)].map((n) => n.toString(16)).join(':'),
    );
  const [head, tail] = text.split('::').map((part) => (part ? part.split(':') : [])) as [string[], string[]?];
  const all = tail ? [...head, ...Array<string>(8 - head.length - tail.length).fill('0'), ...tail] : head;
  return all.map((g) => parseInt(g, 16));
}

/** An IPv4 address as it is, or the /64 network of an IPv6 one. Undefined: not one public address. */
export function networkOf(header: string | string[] | undefined): string | undefined {
  if (typeof header !== 'string') return undefined;
  const ip = header.trim();
  const kind = isIP(ip);
  if (kind === 4) return notPublic.check(ip, 'ipv4') ? undefined : ip;
  if (kind !== 6 || ip.includes('%')) return undefined;
  const g = groups(ip);
  // ::ffff:1.2.3.4 is an IPv4 address in IPv6 form.
  if (g.slice(0, 5).every((n) => n === 0) && g[5] === 0xffff)
    return networkOf([g[6] >> 8, g[6] & 255, g[7] >> 8, g[7] & 255].join('.'));
  if (notPublic.check(ip, 'ipv6')) return undefined;
  return `${g
    .slice(0, 4)
    .map((n) => n.toString(16))
    .join(':')}::/64`;
}

/** The only form in which a visitor's network is stored or compared. */
export const hashNetwork = (secret: string, network: string) =>
  createHmac('sha256', secret).update(`network:${network}`).digest('hex');
