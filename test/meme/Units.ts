// Step 0: can a token worth a tiny fraction of a cent trade on the live market contract, unchanged?
// The token, supply and price are those of a token launched with OpenFour's toolkit on a local copy of BSC testnet:
// 10 billion tokens, 18 decimals, 2,000,000,000 tokens and 0.098 WBNB in the pool, BNB at $452.67662923.
import assert from 'node:assert/strict';
import { it } from 'node:test';

import { network } from 'hardhat';

import { freshBlock } from '../helpers/clock.ts';

const TOKEN = 10n ** 18n;
const RATE = 10_000n * TOKEN; // one encrypted unit = 10,000 tokens
const USD = 1_000_000n; // cUSDC has 6 decimals
const TICK = 2n;
const NUM_TICKS = 41;
const MID = 20;
// Dollars for 1,000,000 encrypted units (10 billion tokens), with 8 decimals like Chainlink:
// 0.098 WBNB / 2,000,000,000 tokens x BNB price x 10,000,000,000 tokens.
const ANSWER = (98n * 45_267_662_923n * 10n) / (2n * 1000n);

void it('wraps, matches and unwraps at a memecoin price, losing only the documented rounding', async function () {
  const conn = await network.create();
  const { viem, fhevm } = conn;
  const [owner, alice, bob] = await viem.getWalletClients();
  const testClient = await viem.getTestClient();
  const as = (w: typeof owner) => ({ account: w.account });

  const meme = await viem.deployContract('MockERC20', ['Test meme', 'MEME', 18]);
  const usdc = await viem.deployContract('MockERC20', ['USDC (Mock)', 'USDC', 6]);
  const base = await viem.deployContract('MemeWrapper', [meme.address, RATE, 'Confidential meme', 'cMEME']);
  const quote = await viem.deployContract('MockConfidentialWrapper', [usdc.address, 'cUSDC', 'cUSDC']);
  const vault = await viem.deployContract('FathomVault', [owner.account.address]);
  const feed = await viem.deployContract('MockPriceFeed', [ANSWER]);
  const market = await viem.deployContract('FathomMarket', [
    vault.address,
    base.address,
    quote.address,
    feed.address,
    TICK,
    NUM_TICKS,
  ]);
  await vault.write.addToken([base.address]);
  await vault.write.addToken([quote.address]);
  await vault.write.setMarket([market.address, true]);
  await vault.write.finalize();

  const encrypt = async (to: `0x${string}`, user: typeof owner, value: bigint) => {
    const { encryptedValues, inputProof } = await fhevm.client.encryptValues({
      values: [{ type: 'euint64', value }],
      contractAddress: to,
      userAddress: user.account.address,
    });
    return [encryptedValues[0], inputProof] as const;
  };
  const order = async (user: typeof owner, isBuy: boolean, size: bigint, tick: number) => {
    const { encryptedValues, inputProof } = await fhevm.client.encryptValues({
      values: [
        { type: 'euint64', value: size },
        { type: 'euint8', value: BigInt(tick) },
      ],
      contractAddress: market.address,
      userAddress: user.account.address,
    });
    await market.write.placeOrder([isBuy, encryptedValues[0], encryptedValues[1], inputProof], as(user));
  };
  const read = async (euint64: `0x${string}`, contractAddress: `0x${string}`, user: typeof owner) => {
    await freshBlock(conn);
    return fhevm.helpers.decryptUint64({ euint64, contractAddress, userAddress: user.account.address });
  };
  const held = async (user: typeof owner, token: `0x${string}`) =>
    read(await vault.read.balanceOf([user.account.address, token]), vault.address, user);

  // Bob holds 123,456,789.5 tokens and wraps them all: 12,345 whole units. The rest never leaves the wallet.
  const holding = (1_234_567_895n * TOKEN) / 10n;
  const units = holding / RATE;
  const dust = holding % RATE;
  assert.equal(units, 12_345n);
  await meme.write.mint([bob.account.address, holding]);
  await meme.write.approve([base.address, holding], as(bob));
  await base.write.wrap([bob.account.address, holding], as(bob));
  assert.equal(await meme.read.balanceOf([bob.account.address]), dust);

  const cash = 10n * USD;
  await usdc.write.mint([alice.account.address, cash]);
  await usdc.write.approve([quote.address, cash], as(alice));
  await quote.write.wrap([alice.account.address, cash], as(alice));
  await base.write.setOperator([vault.address, 2 ** 48 - 1], as(bob));
  await quote.write.setOperator([vault.address, 2 ** 48 - 1], as(alice));
  await vault.write.deposit([base.address, ...(await encrypt(vault.address, bob, units))], as(bob));
  await vault.write.deposit([quote.address, ...(await encrypt(vault.address, alice, cash))], as(alice));

  await order(alice, true, 20_000n, MID + 1);
  await order(bob, false, units, MID - 1);
  const batch = await market.read.currentBatch();
  await testClient.setNextBlockTimestamp({ timestamp: await market.read.batchClosesAt([batch]) });
  await market.write.settle([batch]);

  const [, price] = await market.read.batchInfo([batch]);
  const cost = units * price;
  assert.equal(price, 222n);
  const [, , , fill] = await market.read.orderHandles([1n]);
  assert.equal(await read(fill, market.address, bob), units);
  assert.equal(await held(alice, base.address), units);
  assert.equal(await held(alice, quote.address), cash - cost);
  assert.equal(await held(bob, quote.address), cost);
  assert.equal(await held(bob, base.address), 0n);

  // Alice takes the tokens out again: exactly the whole units come back.
  await vault.write.withdraw([base.address, ...(await encrypt(vault.address, alice, units))], as(alice));
  const [out, proof] = await encrypt(base.address, alice, units);
  await base.write.unwrap([alice.account.address, alice.account.address, out, proof], as(alice));
  const [request] = await base.getEvents.UnwrapRequested();
  const id = request.args.unwrapRequestId;
  assert.ok(id);
  const open = await fhevm.client.decryptPublicValuesWithSignatures({ encryptedValues: [id] });
  await base.write.finalizeUnwrap([id, units, open.checkSignaturesArgs.decryptionProof]);
  const back = await meme.read.balanceOf([alice.account.address]);
  assert.equal(back, units * RATE);
  assert.equal(back + dust, holding, 'no token is lost');

  const show = (x: bigint, d: number) => (Number(x) / 10 ** d).toLocaleString('en-US', { maximumFractionDigits: 8 });
  console.log(`feed: $${show(ANSWER, 8)} per 1,000,000 units = $${(Number(ANSWER) / 1e18).toExponential(4)} a token`);
  console.log(`batch price: $${price} per 1,000,000 units = $${(Number(price) / 1e10).toExponential(4)} a token`);
  console.log(`wrapped ${units} units = ${show(back, 18)} tokens; ${show(dust, 18)} stayed in the wallet`);
  console.log(`paid ${units} x ${price} = $${show(cost, 6)}; exact feed price: $${show(units * ANSWER, 14)}`);
});
