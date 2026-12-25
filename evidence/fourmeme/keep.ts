// Calls the price feed's update() every 12 minutes while we test, from an ordinary helper wallet with no rights.
//   node evidence/fourmeme/keep.ts [minutes]
// Appends each transaction to evidence/data/fourmeme/updates.json. The wallet's key is derived from the deployer's
// (scripts/demo/lib.ts, helper 3), held in memory and never printed.
import { existsSync, readFileSync } from 'node:fs';

import { encodePacked, keccak256 } from 'viem';

import { artifact, connectKey, envKey, type TxRecord } from '../../scripts/lib/chain.ts';
import { chainNow, read, sleep, writeJson } from '../../scripts/demo/lib.ts';
import type { MemeDeployment } from './checks.ts';

const OUT = 'evidence/data/fourmeme/updates.json';
const EVERY = 12n * 60n;
const until = Date.now() + Number(process.argv[2] ?? '180') * 60_000;
const { contracts } = JSON.parse(readFileSync('evidence/data/fourmeme/deployment.json', 'utf8')) as MemeDeployment;
const feed = { address: contracts.MemePriceFeed, abi: artifact('MemePriceFeed', 'meme/MemePriceFeed.sol').abi };
const helper = await connectKey(
  keccak256(encodePacked(['bytes32', 'string'], [envKey('DEPLOYER_PRIVATE_KEY'), 'fathom-helper-3'])),
);
const before = existsSync(OUT) ? (JSON.parse(readFileSync(OUT, 'utf8')) as { txs: TxRecord[] }).txs : [];

while (Date.now() < until) {
  const age = (await chainNow()) - (await read<bigint>(feed, 'lastObservationAt'));
  if (age >= EVERY) {
    try {
      await helper.send(feed.address, feed.abi, 'update', [], 'update() of the price feed');
      writeJson(OUT, {
        chainId: 97,
        script: 'evidence/fourmeme/keep.ts',
        caller: helper.account.address,
        txs: [...before, ...helper.log],
      });
    } catch (e) {
      console.log(`update failed, trying again: ${String(e).split('\n')[0]}`);
    }
  }
  await sleep(20_000);
}
process.exit(0);
