import { network } from 'hardhat';

import { freshBlock } from './clock.ts';

type Conn = Awaited<ReturnType<typeof network.create>>;
export type Wallet = Awaited<ReturnType<Conn['viem']['getWalletClients']>>[number];
type Hex = `0x${string}`;
export type Asset = 'base' | 'quote';

export const TOKEN = 10n ** 18n;
export const RATE = 200_000n * TOKEN; // one encrypted unit = 200,000 tokens
export const USD = 1_000_000n; // cUSDC has 6 decimals
export const MID = 20; // the opening price's tick, of 41
export const WBNB = '0xae13d989daC2f0dEbFf460aC112a837C89BAa7cd';
export const FACTORY = '0x6725F303b657a9451d8BA641348b6761A6CC7a17';
// FTMEME's pool right after graduation (evidence/data/fourmeme/launch.json).
export const POOL_TOKENS = 2_000_000_000n * TOKEN;
export const POOL_BNB = 98n * 10n ** 15n;
export const BNB = 462_58_627_662n;
const OPERATOR_UNTIL = 2 ** 48 - 1;
const MINUTE = 60n;

/** The BNB price that makes 1,000,000 units cost `dollars` in the launch pool (one unit of rounding below it). */
export const bnbFor = (dollars: bigint) => (dollars * 10n ** 8n * POOL_TOKENS * TOKEN) / (POOL_BNB * RATE * USD);

/**
 * A graduated token on mock OpenFour and PancakeSwap contracts, the price adapter, a vault of its own and the meme
 * market, on a fresh local chain with the FHE mock. The mock factory sits at the real testnet factory's address,
 * which the market has as a constant. `creator` is wallet 1.
 */
export async function deployMeme() {
  const conn = await network.create();
  const { viem, fhevm } = conn;
  const wallets = await viem.getWalletClients();
  const [owner, creator] = wallets;
  const testClient = await viem.getTestClient();
  const publicClient = await viem.getPublicClient();
  const now = async () => (await publicClient.getBlock()).timestamp;

  const meme = await viem.deployContract('MockOpenFourToken');
  const usdc = await viem.deployContract('MockERC20', ['USDC (Mock)', 'USDC', 6]);
  const base = await viem.deployContract('MemeWrapper', [meme.address, RATE, 'Confidential meme', 'cTMEME']);
  const quote = await viem.deployContract('MockConfidentialWrapper', [usdc.address, 'cUSDC', 'cUSDC']);
  const pair = await viem.deployContract('MockPancakePair', [meme.address, WBNB]);
  await pair.write.trade([POOL_TOKENS, POOL_BNB]);

  const template = await viem.deployContract('MockPancakeFactory');
  const code = await publicClient.getCode({ address: template.address });
  await testClient.setCode({ address: FACTORY, bytecode: code ?? '0x' });
  const factory = await viem.getContractAt('MockPancakeFactory', FACTORY);
  await factory.write.setPair([meme.address, WBNB, pair.address]);

  const openFourVault = await viem.deployContract('MockOpenFourVault');
  const core = await viem.deployContract('MockOpenFourCore');
  await core.write.create([meme.address, creator.account.address, openFourVault.address]);
  await openFourVault.write.setPhase([3]);
  await meme.write.setMigratedPool([pair.address, true]);
  // Like the real token: true for addresses that are not the live pool too.
  await meme.write.setMigratedPool([owner.account.address, true]);

  const bnbFeed = await viem.deployContract('MockPriceFeed', [BNB]);
  const feed = await viem.deployContract('MemePriceFeed', [base.address, pair.address, bnbFeed.address]);
  const vault = await viem.deployContract('FathomVault', [owner.account.address]);
  const market = await viem.deployContract('FathomMemeMarket', [
    vault.address,
    base.address,
    quote.address,
    feed.address,
    core.address,
  ]);
  await vault.write.addToken([base.address]);
  await vault.write.addToken([quote.address]);
  await vault.write.setMarket([market.address, true]);
  await vault.write.finalize();

  // The base token and its wrapper through the same ABIs as the quote's, so that one function serves both.
  const tokens = {
    base: {
      erc20: await viem.getContractAt('MockERC20', meme.address),
      wrapper: await viem.getContractAt('MockConfidentialWrapper', base.address),
    },
    quote: { erc20: usdc, wrapper: quote },
  };
  let bnb = BNB;

  /** Moves the clock to `timestamp` as a keeper would leave it: an observation recorded and the BNB price fresh. */
  async function moveTo(timestamp: bigint) {
    if (timestamp > (await now())) await testClient.setNextBlockTimestamp({ timestamp });
    await testClient.mine({ blocks: 1 });
    await feed.write.update();
    await bnbFeed.write.set([bnb]);
  }
  /** Passes `minutes`, with an `update()` every 20 minutes. */
  async function pass(minutes: bigint) {
    const end = (await now()) + minutes * MINUTE;
    for (let t = (await now()) + 20n * MINUTE; t < end; t += 20n * MINUTE) await moveTo(t);
    await moveTo(end);
  }
  /** Changes the BNB price, and with it the token's dollar price, at once. */
  async function setBnb(answer: bigint) {
    bnb = answer;
    await bnbFeed.write.set([answer]);
  }
  const answer = async () => (await feed.read.latestRoundData())[1];

  /** Moves to the start of the next batch and returns the batch that just closed. */
  async function closeBatch() {
    const batch = await market.read.currentBatch();
    await moveTo(await market.read.batchClosesAt([batch]));
    return batch;
  }

  async function encrypt64(contractAddress: Hex, user: Wallet, value: bigint) {
    const { encryptedValues, inputProof } = await fhevm.client.encryptValues({
      values: [{ type: 'euint64', value }],
      contractAddress,
      userAddress: user.account.address,
    });
    return [encryptedValues[0], inputProof] as const;
  }

  /** Mints `amount` token base units and wraps them; the wrapper takes whole units only. */
  async function wrap(user: Wallet, asset: Asset, amount: bigint) {
    const { erc20, wrapper } = tokens[asset];
    const as = { account: user.account };
    await erc20.write.mint([user.account.address, amount], as);
    await erc20.write.approve([wrapper.address, amount], as);
    await wrapper.write.wrap([user.account.address, amount], as);
    await wrapper.write.setOperator([vault.address, OPERATOR_UNTIL], as);
  }
  /** Moves `units` wrapped units into the vault. */
  async function depositWrapped(user: Wallet, asset: Asset, units: bigint) {
    const [handle, proof] = await encrypt64(vault.address, user, units);
    return vault.write.deposit([tokens[asset].wrapper.address, handle, proof], { account: user.account });
  }
  async function deposit(user: Wallet, asset: Asset, units: bigint) {
    await wrap(user, asset, asset === 'base' ? units * RATE : units);
    return depositWrapped(user, asset, units);
  }
  async function withdraw(user: Wallet, asset: Asset, units: bigint) {
    const [handle, proof] = await encrypt64(vault.address, user, units);
    return vault.write.withdraw([tokens[asset].wrapper.address, handle, proof], { account: user.account });
  }

  async function place(user: Wallet, isBuy: boolean, size: bigint, tick: number) {
    const { encryptedValues, inputProof } = await fhevm.client.encryptValues({
      values: [
        { type: 'euint64', value: size },
        { type: 'euint8', value: BigInt(tick) },
      ],
      contractAddress: market.address,
      userAddress: user.account.address,
    });
    // Slow machines: an empty batch near its end is started afresh, so that a test's orders share one batch.
    const batch = await market.read.currentBatch();
    const [, , buys, sells] = await market.read.batchInfo([batch]);
    const left = (await market.read.batchClosesAt([batch])) - (await now());
    if (buys.length + sells.length === 0 && left < 240n) await closeBatch();
    const id = await market.read.orderCount();
    const hash = await market.write.placeOrder([isBuy, encryptedValues[0], encryptedValues[1], inputProof], {
      account: user.account,
    });
    return { id, hash };
  }

  const decrypt64 = async (euint64: Hex, contractAddress: Hex, user: Wallet) => {
    await freshBlock(conn);
    return fhevm.helpers.decryptUint64({ euint64, contractAddress, userAddress: user.account.address });
  };
  const decrypt8 = async (euint8: Hex, contractAddress: Hex, user: Wallet) => {
    await freshBlock(conn);
    return fhevm.helpers.decryptUint8({ euint8, contractAddress, userAddress: user.account.address });
  };
  /** Decrypts with no wallet at all. Rejects unless the contract made the value public. */
  const decryptPublic = (handle: Hex) => fhevm.client.decryptPublicValuesWithSignatures({ encryptedValues: [handle] });

  /** The free vault balance. A trader who never had one has no ciphertext yet: that is 0. */
  const balanceOf = async (user: Wallet, asset: Asset) => {
    const handle = await vault.read.balanceOf([user.account.address, tokens[asset].wrapper.address]);
    return BigInt(handle) === 0n ? 0n : decrypt64(handle, vault.address, user);
  };
  const fillHandle = async (id: bigint) => (await market.read.orderHandles([id]))[3];
  const fillOf = async (id: bigint, user: Wallet) => decrypt64(await fillHandle(id), market.address, user);

  // Until now there is one observation, from the adapter's constructor.
  await pass(35n);

  return {
    conn,
    fhevm,
    viem,
    wallets,
    owner,
    creator,
    testClient,
    publicClient,
    now,
    meme,
    core,
    openFourVault,
    factory,
    pair,
    bnbFeed,
    feed,
    vault,
    market,
    tokens,
    pass,
    setBnb,
    answer,
    closeBatch,
    encrypt64,
    wrap,
    depositWrapped,
    deposit,
    withdraw,
    place,
    decrypt64,
    decrypt8,
    decryptPublic,
    balanceOf,
    fillHandle,
    fillOf,
  };
}
