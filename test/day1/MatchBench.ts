import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { network } from 'hardhat';

import { freshBlock } from '../helpers/clock.ts';

const MAX_TX = 20_000_000;
const MAX_DEPTH = 5_000_000;

void describe('Day 1 matching benchmark', async function () {
  const conn = await network.create();
  const { fhevm, viem } = conn;
  const [alice, bob, carol] = await viem.getWalletClients();

  async function seeded(buys: number, sells: number) {
    const bench = await viem.deployContract('MatchBench');
    await bench.write.seed([BigInt(buys), BigInt(sells)]);
    return bench;
  }

  void it('fills a 1-vs-1 match, settles at the reference price and keeps fills private', async function () {
    const bench = await viem.deployContract('MatchBench');
    const place = async (isBuy: boolean, wallet: typeof alice, size: bigint, tick: bigint) => {
      const { encryptedValues, inputProof } = await fhevm.client.encryptValues({
        values: [
          { type: 'euint64', value: size },
          { type: 'euint8', value: tick },
        ],
        contractAddress: bench.address,
        userAddress: wallet.account.address,
      });
      await bench.write.place([isBuy, encryptedValues[0], encryptedValues[1], inputProof], {
        account: wallet.account,
      });
    };
    await place(true, alice, 10_000_000n, 6n);
    await place(false, bob, 4_000_000n, 4n);
    await bench.write.settle([true]);

    const read = async (euint64: `0x${string}`, wallet: typeof alice) => {
      await freshBlock(conn);
      return fhevm.helpers.decryptUint64({
        euint64,
        contractAddress: bench.address,
        userAddress: wallet.account.address,
      });
    };
    const [aBase, aQuote] = await bench.read.balancesOf([alice.account.address]);
    const [bBase, bQuote] = await bench.read.balancesOf([bob.account.address]);
    assert.equal(await read(aBase, alice), 4_000_000n);
    assert.equal(await read(aQuote, alice), 10_000_000n * 456n - 4_000_000n * 438n);
    assert.equal(await read(bBase, bob), 0n);
    assert.equal(await read(bQuote, bob), 4_000_000n * 438n);

    const aliceFill = await bench.read.fillOf([true, 0n]);
    await assert.rejects(read(aliceFill, bob));
    await assert.rejects(read(aliceFill, carol));
  });

  void it('reports HCU per batch shape', async function () {
    const one = await seeded(1, 1);
    const cs = await fhevm.computeTransactionHCU(await one.write.compareSelect([0n]));
    console.log(`compare+select: ${String(cs.globalHCU)} HCU, depth ${String(cs.maxHCUDepth)}`);

    console.log('buys sells | fills-only HCU / depth | full HCU / depth');
    for (const [b, s] of [
      [1, 1],
      [2, 2],
      [4, 4],
      [6, 6],
      [7, 7],
      [8, 8],
      [10, 2],
      [11, 4],
      [12, 4],
      [15, 1],
    ]) {
      const cells = [];
      for (const full of [false, true]) {
        const bench = await seeded(b, s);
        try {
          const hcu = await fhevm.computeTransactionHCU(await bench.write.settle([full]));
          const ok = hcu.globalHCU <= MAX_TX && hcu.maxHCUDepth <= MAX_DEPTH;
          cells.push(`${String(hcu.globalHCU)} / ${String(hcu.maxHCUDepth)}${ok ? '' : ' OVER LIMIT'}`);
        } catch (e) {
          cells.push(`REVERTS ${/HCU\w+/.exec(String(e))?.[0] ?? String(e).slice(0, 160)}`);
        }
      }
      console.log(`${String(b)} ${String(s)} | ${cells.join(' | ')}`);
    }
  });
});
