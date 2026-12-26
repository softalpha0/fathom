// node services/guest/check-address.ts https://your-guest-service.up.railway.app
//
// Can the visitor address that Railway reports be trusted? Run it with GUEST_ADDRESS_CHECK=on and before GUEST_ON=on.
// It asks a public service what this computer's internet address is, then asks the guest service whether Railway
// reports the same one, also when a request tries to lie about it. It prints yes or no, never the address.
import { isIP } from 'node:net';

const url = (process.argv[2] ?? '').replace(/\/+$/, '').replace(/\/status$/, '');
if (!/^https?:\/\//.test(url)) throw new Error('Give the service’s address, for example https://….up.railway.app');
const FAKE = '203.0.113.9'; // reserved for documentation: nobody has it

const mine = (
  await Promise.all(
    ['https://api.ipify.org', 'https://api6.ipify.org'].map((u) =>
      fetch(u, { signal: AbortSignal.timeout(10_000) }).then(
        (r) => r.text(),
        () => '',
      ),
    ),
  )
).filter((ip) => isIP(ip.trim()));
if (mine.length === 0) throw new Error('Could not find out this computer’s internet address. Try again.');

async function same(address: string, headers: Record<string, string>): Promise<boolean> {
  const res = await fetch(`${url}/address-check`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ address }),
    signal: AbortSignal.timeout(15_000),
  });
  if (res.status === 404) throw new Error('The check is off: set GUEST_ADDRESS_CHECK to on in Railway first.');
  if (!res.ok) throw new Error(`The service answered ${res.status}.`);
  return ((await res.json()) as { same: boolean }).same;
}
const isMine = async (headers: Record<string, string>) =>
  (await Promise.all(mine.map((ip) => same(ip, headers)))).includes(true);

const lies = { 'x-real-ip': FAKE, 'x-forwarded-for': FAKE, forwarded: `for=${FAKE}` };
const results = [
  ['Railway reports this computer’s real address', await isMine({})],
  ['It still does when a request claims another address', await isMine(lies)],
  ['The false address is not believed', !(await same(FAKE, lies))],
] as const;
for (const [what, ok] of results) console.log(`${ok ? 'PASS' : 'FAIL'}  ${what}`);
const ok = results.every(([, r]) => r);
console.log(ok ? 'The address can be used for the limit.' : 'STOP: leave GUEST_ON off. The address cannot be trusted.');
process.exitCode = ok ? 0 : 1;
