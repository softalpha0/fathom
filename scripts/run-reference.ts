// Runs the reference-matcher check over 100 random batches (the default `pnpm test` runs 10).
// Works the same in PowerShell, cmd and bash, which differ in how they set environment variables.
import { spawnSync } from 'node:child_process';

const batches = process.argv[2] ?? '100';
const r = spawnSync(
  'npx',
  ['hardhat', 'test', 'test/reference/ReferencePlan.ts', 'test/reference/FathomReference.ts'],
  {
    stdio: 'inherit',
    shell: true,
    env: { ...process.env, REF_BATCHES: batches },
  },
);
process.exit(r.status ?? 1);
