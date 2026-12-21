// pnpm demo:cancel-open: cancel the demo wallets' open orders on the recorded market and unlock their funds.
// Needed when the feed has left the ladder: settle reverts then, and cancelling is how traders get funds back.
import { loadDeployment, parties, read, writeJson } from './lib.ts';

const { alice, bob } = await parties();
const { vault, market } = loadDeployment();
const count = await read<bigint>(market, 'orderCount');
const cancelled: bigint[] = [];
for (let id = 0n; id < count; id++) {
  const [trader, batch, , isCancelled] = await read<[string, bigint, boolean, boolean]>(market, 'orderInfo', [id]);
  const [settled] = await read<[boolean]>(market, 'batchInfo', [batch]);
  const owner = [alice, bob].find((p) => p.account.address === trader);
  if (settled || isCancelled || !owner) continue;
  await owner.send(market.address, market.abi, 'cancelOrder', [id], `cancel order ${id} (batch ${batch}, unsettled)`);
  cancelled.push(id);
}
const runAt = new Date().toISOString();
if (cancelled.length > 0) {
  writeJson(`evidence/data/testnet/cancel-open-${runAt.slice(0, 10)}.json`, {
    chainId: 97,
    runAt,
    script: 'scripts/demo/cancel-open.ts',
    contracts: { FathomVault: vault.address, FathomMarket: market.address },
    cancelled,
    txs: [...alice.log, ...bob.log],
  });
}
console.log(`${cancelled.length} orders cancelled`);
process.exit(0);
