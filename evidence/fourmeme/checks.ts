// Read-only checks of the deployed meme market. deploy.ts runs them before finalize(), `pnpm verify` runs them for
// anyone. No key.
import {
  getAddress,
  isAddressEqual,
  parseAbi,
  parseEventLogs,
  toEventSelector,
  zeroAddress,
  type Abi,
  type Address,
  type Hex,
  type PublicClient,
  type Transport,
  type Chain,
} from 'viem';

export type Client = PublicClient<Transport, Chain>;
export interface MemeDeployment {
  chainId: number;
  deployer: Address;
  finalized: boolean;
  contracts: { MemeWrapper: Address; MemePriceFeed: Address; FathomVault: Address; FathomMemeMarket: Address };
  txs: { label: string; hash: Hex; gasUsed: string; block: string }[];
}
export interface Launch {
  token: { creator: Address };
  contracts: Record<
    'FTMEME' | 'OpenFourVault' | 'PancakeV2Pair' | 'PancakeV2Factory' | 'ChainlinkBnbUsd' | 'OpenFourCore',
    Address
  >;
}

// Zama's cUSDCMock on BSC testnet: https://docs.zama.org/protocol/addresses/testnet/apps
const CUSDC_MOCK = '0xbD875FBC6048461f703691793049Da082CeF9e78';
const WBNB = '0xae13d989daC2f0dEbFf460aC112a837C89BAa7cd';
export const RATE = 200_000n * 10n ** 18n;
// ACL and KMSVerifier of BSC testnet: @fhevm/solidity/config/ZamaConfig.sol, _getBscTestnetConfig.
export const ACL = '0x9Adac873Ae2f737AF011f0778305Cff0B220ac36';
export const KMS_VERIFIER = '0x1F7CAD0c05fDED5F988683AdfDB4F242b310cdcB';
export const zamaAbi = parseAbi([
  'function isAllowedForDecryption(bytes32 handle) view returns (bool)',
  'function persistAllowed(bytes32 handle, address account) view returns (bool)',
  'function verifyDecryptionEIP712KMSSignatures(bytes32[] handles, bytes clear, bytes proof) returns (bool)',
]);

const abi = parseAbi([
  'function underlying() view returns (address)',
  'function rate() view returns (uint256)',
  'function decimals() view returns (uint8)',
  'function wrapper() view returns (address)',
  'function pair() view returns (address)',
  'function bnbUsd() view returns (address)',
  'function tokenIsToken0() view returns (bool)',
  'function MIN_WINDOW() view returns (uint256)',
  'function MAX_WINDOW() view returns (uint256)',
  'function vault() view returns (address)',
  'function base() view returns (address)',
  'function quote() view returns (address)',
  'function feed() view returns (address)',
  'function core() view returns (address)',
  'function memecoin() view returns (address)',
  'function creator() view returns (address)',
  'function FACTORY() view returns (address)',
  'function MIN_SIZE() view returns (uint64)',
  'function PRICE_CAP() view returns (uint64)',
  'function NUM_TICKS() view returns (uint8)',
  'function owner() view returns (address)',
  'function finalized() view returns (bool)',
  'function tokens() view returns (address[])',
  'function isToken(address) view returns (bool)',
  'function isMarket(address) view returns (bool)',
  'function getPair(address, address) view returns (address)',
  'function migratedPools(address) view returns (bool)',
  'function phase() view returns (uint8)',
]);
const MARKET_SET = toEventSelector('MarketSet(address,bool)');

/** Every address and setting of the four contracts, and the vault's lists, as [what, passed]. */
export async function deploymentChecks(
  client: Client,
  d: MemeDeployment,
  launch: Launch,
): Promise<[string, boolean][]> {
  const c = d.contracts;
  const l = launch.contracts;
  const out: [string, boolean][] = [];
  // The function name varies, so viem cannot infer the arguments: plain Abi typing.
  const plainAbi: Abi = abi;
  const get = (address: Address, functionName: string, args: readonly unknown[] = []): Promise<unknown> =>
    client.readContract({ address, abi: plainAbi, functionName, args });
  const show = (v: unknown) => (typeof v === 'string' && v.startsWith('0x') ? getAddress(v) : String(v));
  const is = async (name: string, address: Address, fn: string, want: unknown, args: readonly unknown[] = []) => {
    const got = await get(address, fn, args);
    out.push([`${name}.${fn}(${args.map(show).join(', ')}) = ${show(want)}`, show(got) === show(want)]);
  };

  await is('wrapper', c.MemeWrapper, 'underlying', l.FTMEME);
  await is('wrapper', c.MemeWrapper, 'rate', RATE);
  await is('wrapper', c.MemeWrapper, 'decimals', 6);
  await is('feed', c.MemePriceFeed, 'wrapper', c.MemeWrapper);
  await is('feed', c.MemePriceFeed, 'pair', l.PancakeV2Pair);
  await is('feed', c.MemePriceFeed, 'bnbUsd', l.ChainlinkBnbUsd);
  await is('feed', c.MemePriceFeed, 'tokenIsToken0', true);
  await is('feed', c.MemePriceFeed, 'decimals', 8);
  await is('feed', c.MemePriceFeed, 'MIN_WINDOW', 1800n);
  await is('feed', c.MemePriceFeed, 'MAX_WINDOW', 3600n);
  const market = c.FathomMemeMarket;
  await is('market', market, 'vault', c.FathomVault);
  await is('market', market, 'base', c.MemeWrapper);
  await is('market', market, 'quote', CUSDC_MOCK);
  await is('market', market, 'feed', c.MemePriceFeed);
  await is('market', market, 'core', l.OpenFourCore);
  await is('market', market, 'memecoin', l.FTMEME);
  await is('market', market, 'creator', launch.token.creator);
  await is('market', market, 'FACTORY', l.PancakeV2Factory);
  await is('market', market, 'MIN_SIZE', 10n);
  await is('market', market, 'PRICE_CAP', 1_000_000n);
  await is('market', market, 'NUM_TICKS', 41);
  await is('PancakeSwap factory', l.PancakeV2Factory, 'getPair', l.PancakeV2Pair, [l.FTMEME, WBNB]);
  await is('FTMEME', l.FTMEME, 'migratedPools', true, [l.PancakeV2Pair]);
  await is('OpenFour vault', l.OpenFourVault, 'phase', 3);

  const vault = c.FathomVault;
  const tokens = (await get(vault, 'tokens')) as Address[];
  out.push([
    'vault.tokens() is exactly the wrapper and cUSDCMock',
    tokens.length === 2 && isAddressEqual(tokens[0], c.MemeWrapper) && isAddressEqual(tokens[1], CUSDC_MOCK),
  ]);
  await is('vault', vault, 'isToken', true, [c.MemeWrapper]);
  await is('vault', vault, 'isToken', true, [CUSDC_MOCK]);
  await is('vault', vault, 'isMarket', true, [market]);
  await is('vault', vault, 'isMarket', false, [d.deployer]);
  // The vault has no list of markets, so its events are read from every setup transaction: one market, ever. The
  // owner's transactions are the only way to add one, and all of them are in the record.
  const markets: Address[] = [];
  for (const tx of d.txs) {
    const { logs } = await client.getTransactionReceipt({ hash: tx.hash });
    for (const log of logs)
      if (isAddressEqual(log.address, vault) && log.topics[0] === MARKET_SET)
        markets.push(getAddress(`0x${(log.topics[1] ?? '').slice(26)}`));
  }
  out.push([
    'MarketSet was emitted once in the setup, for the meme market',
    markets.length === 1 && isAddressEqual(markets[0], market),
  ]);
  await is('vault', vault, 'finalized', d.finalized);
  await is('vault', vault, 'owner', d.finalized ? zeroAddress : d.deployer);
  return out;
}

export interface MemeOrder {
  who: string;
  trader: Address;
  id: string;
  isBuy: boolean;
  tx: Hex;
  handles: Hex[];
}
export interface MemeTrades {
  market: Address;
  wallets: Record<string, Address>;
  batches: { name: string; batch: string; price: string; settleTx: Hex; orders: MemeOrder[] }[];
  /** Absent until the relayer has opened it. */
  creatorFill?: { handle: Hex; value: string; abiEncoded: Hex; decryptionProof: Hex };
}
const tradeAbi = parseAbi([
  'event OrderPlaced(uint256 indexed orderId, uint64 indexed batchId, address indexed trader, bool isBuy)',
  'event CreatorFillPublic(uint256 indexed orderId, uint64 indexed batchId, bytes32 fill)',
  'event BatchSettled(uint64 indexed batchId, uint64 price, uint256 buys, uint256 sells)',
  'function orderHandles(uint256 orderId) view returns (bytes32 size, bytes32 limit, bytes32 locked, bytes32 fill)',
]);

/**
 * The public side of the two recorded batches, as [what, passed]: who may decrypt each fill is read from Zama's
 * access list on chain, and the creator's opened fill is checked against the KMS signatures, also on chain. What the
 * ordinary traders decrypted ("recorded" in the file) cannot be checked by anyone else, and is not checked here.
 */
export async function tradeChecks(client: Client, t: MemeTrades, creator: Address): Promise<[string, boolean][]> {
  const out: [string, boolean][] = [];
  const acl = { address: ACL, abi: zamaAbi } as const;
  const isPublic = (h: Hex) => client.readContract({ ...acl, functionName: 'isAllowedForDecryption', args: [h] });
  const canRead = (h: Hex, a: Address) => client.readContract({ ...acl, functionName: 'persistAllowed', args: [h, a] });
  for (const b of t.batches) {
    const { logs } = await client.getTransactionReceipt({ hash: b.settleTx });
    const ours = logs.filter((l) => isAddressEqual(l.address, t.market));
    const settled = parseEventLogs({ abi: tradeAbi, logs: ours, eventName: 'BatchSettled' }).at(0)?.args;
    const buys = b.orders.filter((o) => o.isBuy).length;
    out.push([
      `${b.name}: batch, price and order counts in BatchSettled`,
      settled?.batchId.toString() === b.batch &&
        settled.price.toString() === b.price &&
        Number(settled.buys) === buys &&
        Number(settled.sells) === b.orders.length - buys,
    ]);
    const opened = parseEventLogs({ abi: tradeAbi, logs: ours, eventName: 'CreatorFillPublic' }).map((l) => l.args);
    const byCreator = b.orders.filter((o) => isAddressEqual(o.trader, creator));
    out.push([
      `${b.name}: CreatorFillPublic for the creator's ${byCreator.length} order(s) and no other`,
      opened.length === byCreator.length &&
        byCreator.every((o) => opened.some((e) => e.orderId.toString() === o.id && e.fill === o.handles[3])),
    ]);
    for (const o of b.orders) {
      const name = `order ${o.id} (${o.who})`;
      const receipt = await client.getTransactionReceipt({ hash: o.tx });
      const placed = parseEventLogs({ abi: tradeAbi, logs: receipt.logs, eventName: 'OrderPlaced' }).at(0)?.args;
      out.push([
        `${name}: id, batch, trader and side in OrderPlaced`,
        placed?.orderId.toString() === o.id &&
          placed.batchId.toString() === b.batch &&
          isAddressEqual(placed.trader, o.trader) &&
          placed.isBuy === o.isBuy,
      ]);
      const handles = await client.readContract({
        address: t.market,
        abi: tradeAbi,
        functionName: 'orderHandles',
        args: [BigInt(o.id)],
      });
      out.push([`${name}: the four stored handles`, handles.join() === o.handles.join()]);
      const fillIsPublic = isAddressEqual(o.trader, creator);
      out.push([
        `${name}: the fill is ${fillIsPublic ? 'public' : 'not public'}`,
        (await isPublic(o.handles[3])) === fillIsPublic,
      ]);
      const rest = await Promise.all(o.handles.slice(0, 3).map(isPublic));
      out.push([`${name}: size, limit and lock are not public`, !rest.includes(true)]);
      const others = Object.values(t.wallets).filter((a) => !isAddressEqual(a, o.trader));
      const allowed = await Promise.all(others.map((a) => canRead(o.handles[3], a)));
      out.push([
        `${name}: the access list has the trader and none of our ${others.length} other wallets`,
        (await canRead(o.handles[3], o.trader)) && !allowed.includes(true),
      ]);
    }
  }
  const f = t.creatorFill;
  if (!f) return out;
  const sale = t.batches.flatMap((b) => b.orders).find((o) => o.handles[3] === f.handle);
  out.push([
    `the opened creator fill is ${f.value} units, on the creator's own order`,
    !!sale && isAddressEqual(sale.trader, creator) && BigInt(f.abiEncoded) === BigInt(f.value) && BigInt(f.value) > 0n,
  ]);
  const { result } = await client.simulateContract({
    address: KMS_VERIFIER,
    abi: zamaAbi,
    functionName: 'verifyDecryptionEIP712KMSSignatures',
    args: [[f.handle], f.abiEncoded, f.decryptionProof],
  });
  out.push(["Zama's KMS verifier accepts the signatures on that value", result]);
  return out;
}

export interface ServiceTrial {
  service: Address;
  visitor: Address;
  visits: { visitor: 'sells' | 'buys'; batch: string; order: string; answer: string }[];
  txs: { hash: Hex }[];
}
/** The service's trial: in each batch the visitor's order was answered and settled by the service's own wallet. */
export async function serviceChecks(client: Client, t: ServiceTrial, market: Address): Promise<[string, boolean][]> {
  const receipts = await Promise.all(t.txs.map(({ hash }) => client.getTransactionReceipt({ hash })));
  const events = receipts.flatMap((r) =>
    parseEventLogs({ abi: tradeAbi, logs: r.logs.filter((l) => isAddressEqual(l.address, market)) }).map((e) => ({
      ...e,
      from: r.from,
    })),
  );
  const placed = (id: string, batch: string, isBuy: boolean, by: Address) =>
    events.some(
      (e) =>
        e.eventName === 'OrderPlaced' &&
        e.args.orderId.toString() === id &&
        e.args.batchId.toString() === batch &&
        e.args.isBuy === isBuy &&
        isAddressEqual(e.args.trader, by),
    );
  return t.visits.flatMap((v): [string, boolean][] => {
    const visitorBuys = v.visitor === 'buys';
    return [
      [`batch ${v.batch}: order ${v.order} is the visitor's`, placed(v.order, v.batch, visitorBuys, t.visitor)],
      [
        `batch ${v.batch}: order ${v.answer} is the service's, on the other side`,
        placed(v.answer, v.batch, !visitorBuys, t.service),
      ],
      [
        `batch ${v.batch}: settled by the service`,
        events.some(
          (e) =>
            e.eventName === 'BatchSettled' &&
            e.args.batchId.toString() === v.batch &&
            isAddressEqual(e.from, t.service),
        ),
      ],
    ];
  });
}
