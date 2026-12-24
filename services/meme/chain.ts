// The service's hands: the live contracts and Zama's relayer, from one ordinary wallet.
import { type Address, type Hex, zeroHash } from 'viem';

import { artifact, connectKey, CUSDC_MOCK, publicClient, USDC_MOCK } from '../../scripts/lib/chain.ts';
import { chainNow, decrypt, encryptOrder, read, sendOrder } from '../../scripts/demo/lib.ts';
import type { Lifecycle } from '../../scripts/bots/lifecycle.ts';
import { BUY_TICK, CONTRACTS, RATE, SELL_TICK, SIZE } from './config.ts';
import { type Chain, type Relayer, serial } from './service.ts';

const contract = (address: Address, name: string, source: string) => ({ address, abi: artifact(name, source).abi });
const market = contract(CONTRACTS.FathomMemeMarket, 'FathomMemeMarket', 'meme/FathomMemeMarket.sol');
const feed = contract(CONTRACTS.MemePriceFeed, 'MemePriceFeed', 'meme/MemePriceFeed.sol');
const vault = contract(CONTRACTS.FathomVault, 'FathomVault', 'FathomVault.sol');
const wrapper = contract(CONTRACTS.MemeWrapper, 'MemeWrapper', 'meme/MemeWrapper.sol');
const erc20 = artifact('MockERC20', 'mocks/MockERC20.sol').abi;

type EncryptedOrder = Awaited<ReturnType<typeof encryptOrder>>;

export async function connectService(key: Hex, life: Lifecycle, maySend: () => boolean = () => true) {
  const p = await connectKey(key, { allowEmpty: true, maySend });
  const me = p.account.address;
  if ((await read<bigint>(wrapper, 'rate')) !== RATE) throw new Error('the wrapper has another rate');
  const queue = serial();
  p.send = queue.wrap(life.guard(p.send, maySend));

  const token = {
    base: { underlying: CONTRACTS.FTMEME, wrapped: CONTRACTS.MemeWrapper, rate: RATE },
    quote: { underlying: USDC_MOCK, wrapped: CUSDC_MOCK, rate: 1n },
  } as const;

  const chain: Chain = {
    now: chainNow,
    gas: () => publicClient.getBalance({ address: me }),
    lastObservationAt: () => read<bigint>(feed, 'lastObservationAt'),
    currentBatch: () => read<bigint>(market, 'currentBatch'),
    closesAt: (b) => read<bigint>(market, 'batchClosesAt', [b]),
    batch: async (b) => {
      const [settled, , buys, sells] = await read<[boolean, bigint, bigint[], bigint[]]>(market, 'batchInfo', [b]);
      return { settled, buys, sells };
    },
    order: async (id) => {
      const [trader, , , cancelled] = await read<[Address, bigint, boolean, boolean]>(market, 'orderInfo', [id]);
      return { trader, cancelled };
    },
    hasOrdered: (b, isBuy) => read<boolean>(market, 'hasOrdered', [b, me, isBuy]),
    update: async () => {
      await p.send(feed.address, feed.abi, 'update', [], 'service: update()');
    },
    settle: async (b) => {
      await p.send(market.address, market.abi, 'settle', [b], `service: settle batch ${b}`);
    },
    place: async (isBuy, encrypted) => {
      const label = `service: ${isBuy ? 'buy' : 'sell'} order`;
      return (await sendOrder(p, label, market, isBuy, encrypted as EncryptedOrder)).batch;
    },
    balanceHandle: async (asset) => {
      // euint64 comes back as bytes32.
      const h = await read<Hex | undefined>(vault, 'balanceOf', [me, token[asset].wrapped]);
      return h ?? zeroHash;
    },
    depositable: async (asset) => {
      if (asset === 'quote') return 2n ** 63n; // an open mint
      return (await read<bigint>({ address: CONTRACTS.FTMEME, abi: erc20 }, 'balanceOf', [me])) / RATE;
    },
    deposit: async (asset, amount, encrypted) => {
      const { underlying, wrapped, rate } = token[asset];
      const raw = amount * rate;
      const { encryptedValues, inputProof } = encrypted as EncryptedOrder;
      if (asset === 'quote') await p.send(underlying, erc20, 'mint', [me, raw], 'service: mint USDCMock (open faucet)');
      await p.send(underlying, erc20, 'approve', [wrapped, raw], `service: approve the ${asset} wrapper`);
      await p.send(wrapped, wrapper.abi, 'wrap', [me, raw], `service: wrap ${asset}`);
      const until = (await chainNow()) + 86_400n;
      await p.send(wrapped, wrapper.abi, 'setOperator', [vault.address, until], 'service: setOperator(vault)');
      const args = [wrapped, encryptedValues[0], inputProof];
      await p.send(vault.address, vault.abi, 'deposit', args, `service: deposit ${asset}`);
    },
  };

  const relayer: Relayer = {
    encryptAnswer: (isBuy) => encryptOrder(p, market, SIZE, isBuy ? BUY_TICK : SELL_TICK),
    decryptBalance: (handle) => decrypt(p, handle, vault.address),
    encryptDeposit: (amount, signal) =>
      p.sdk.encrypt(
        { values: [{ value: amount, type: 'euint64' }], contractAddress: vault.address, userAddress: me },
        { signal },
      ),
  };
  return { me, chain, relayer, log: p.log, idle: queue.idle };
}
