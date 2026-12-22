// Deploys FathomVault and one FathomMarket (cWBNBMock / cUSDCMock) on BSC testnet and records the addresses.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

import { CHAINLINK_BNB_USD, CUSDC_MOCK, CWBNB_MOCK, DEPLOYMENT_FILE, connect, publicClient } from '../lib/chain.ts';

// Market settings. Whole USD per whole BNB, both tokens at 6 decimals on the encrypted side.
const LADDER_FLOOR = 300n; // ticks cover $300 to $555
const TICK_SIZE = 1n;
const MIN_SIZE = 1_000n; // 0.001 BNB
const BATCH_SECONDS = 60n;
// The testnet feed sometimes goes about 40 minutes between updates, so allow 3 hours.
const MAX_PRICE_AGE = 3n * 3600n;

const { account, deploy, send, log } = await connect();
const vault = await deploy('FathomVault', 'FathomVault.sol', [account.address]);
const market = await deploy('FathomMarket', 'FathomMarket.sol', [
  vault.address,
  CWBNB_MOCK,
  CUSDC_MOCK,
  CHAINLINK_BNB_USD,
  LADDER_FLOOR,
  TICK_SIZE,
  MIN_SIZE,
  BATCH_SECONDS,
  MAX_PRICE_AGE,
]);
await send(vault.address, vault.abi, 'addToken', [CWBNB_MOCK], 'vault.addToken(cWBNBMock)');
await send(vault.address, vault.abi, 'addToken', [CUSDC_MOCK], 'vault.addToken(cUSDCMock)');
await send(vault.address, vault.abi, 'setMarket', [market.address, true], 'vault.setMarket');

const [tick, price] = (await publicClient.readContract({
  ...market,
  functionName: 'referenceTick',
})) as [number, bigint];
console.log(`reference price now: $${price} (tick ${tick})`);

mkdirSync(dirname(DEPLOYMENT_FILE), { recursive: true });
writeFileSync(
  DEPLOYMENT_FILE,
  JSON.stringify(
    {
      chainId: 97,
      deployedAt: new Date().toISOString(),
      deployer: account.address,
      contracts: { FathomVault: vault.address, FathomMarket: market.address },
      market: {
        base: CWBNB_MOCK,
        quote: CUSDC_MOCK,
        feed: CHAINLINK_BNB_USD,
        ladderFloor: LADDER_FLOOR.toString(),
        tickSize: TICK_SIZE.toString(),
        minSize: MIN_SIZE.toString(),
        batchSeconds: BATCH_SECONDS.toString(),
        maxPriceAge: MAX_PRICE_AGE.toString(),
      },
      txs: log,
    },
    null,
    2,
  ) + '\n',
);
console.log(`wrote ${DEPLOYMENT_FILE}`);
process.exit(0);
