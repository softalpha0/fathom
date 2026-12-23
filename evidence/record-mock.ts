// pnpm proof:record: runs the local test suites (FHE mock) and records their results in evidence/data/mock/tests.json,
// which `pnpm proof` reads. Run it after a change to contracts or tests, then `pnpm proof`.
//   pnpm test                -> tests passing and failing, attack tests by attack, HCU per step (mock)
//   pnpm test:reference 100  -> reference matcher over 100 random batches
// Pass --skip-reference to keep the recorded 100-batch result and rerun only `pnpm test`.
import { execSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';

const OUT = 'evidence/data/mock/tests.json';

function run(args: string[], env: Record<string, string> = {}) {
  console.log(`> ${args.join(' ')}`);
  const r = spawnSync('npx', args, {
    shell: true,
    encoding: 'utf8',
    env: { ...process.env, ...env },
    maxBuffer: 64 << 20,
  });
  const out = `${r.stdout}\n${r.stderr}`;
  process.stdout.write(
    out
      .split('\n')
      .filter((l) => /passing|failing|matched|Attack \d+/.test(l))
      .join('\n') + '\n',
  );
  return { out, status: r.status ?? 1 };
}

const num = (out: string, re: RegExp) => Number(re.exec(out)?.[1] ?? 0);
function reference(out: string) {
  const m = /(\d+) of (\d+) batches matched the reference \((\d+) fills, seed (\d+)\)/.exec(out);
  return m ? { matched: Number(m[1]), batches: Number(m[2]), fills: Number(m[3]), seed: Number(m[4]) } : undefined;
}

const previous = existsSync(OUT) ? (JSON.parse(readFileSync(OUT, 'utf8')) as { reference100?: unknown }) : {};
const test = run(['hardhat', 'test']);
if (num(test.out, /(\d+) passing/) === 0) throw new Error('No test ran: nothing recorded.');

// Attack tests: the lines under each "Attack N: ..." heading.
const attacks: { number: number; name: string; passing: number; failing: number }[] = [];
let current: (typeof attacks)[number] | undefined;
for (const line of test.out.split('\n')) {
  const head = /^ {2}Attack (\d+): (.+)$/.exec(line);
  if (head) {
    current = { number: Number(head[1]), name: head[2].trim(), passing: 0, failing: 0 };
    attacks.push(current);
  } else if (/^ {2}\S/.test(line)) current = undefined;
  else if (current && /^ {4}✔/.test(line)) current.passing++;
  else if (current && /^ {4}\d+\) /.test(line)) current.failing++;
}

// HCU per step (mock), from the table the HCU test prints.
const hcu = test.out
  .split('\n')
  .map((l) => /^(.+?) \| (\d+) \| (\d+) \| (\d+)$/.exec(l.trim()))
  .filter((m): m is RegExpExecArray => !!m)
  .map((m) => ({ step: m[1], hcu: Number(m[2]), depth: Number(m[3]), localGas: Number(m[4]) }));

const reference100 = process.argv.includes('--skip-reference')
  ? previous.reference100
  : reference(run(['hardhat', 'test', 'test/reference/FathomReference.ts'], { REF_BATCHES: '100' }).out);

const data = {
  recordedAt: new Date().toISOString(),
  commit: execSync('git rev-parse --short HEAD', { encoding: 'utf8' }).trim(),
  script: 'evidence/record-mock.ts',
  mode: 'local Hardhat chain with the FHE mock',
  tests: { passing: num(test.out, /(\d+) passing/), failing: num(test.out, /(\d+) failing/) },
  attacks,
  reference10: reference(test.out),
  reference100,
  hcu,
};
mkdirSync('evidence/data/mock', { recursive: true });
writeFileSync(OUT, JSON.stringify(data, null, 2) + '\n');
console.log(`wrote ${OUT}: ${data.tests.passing} passing, ${data.tests.failing} failing`);
process.exit(test.status === 0 && data.tests.failing === 0 ? 0 : 1);
