// Two settled batches on the live meme market, with real encrypted inputs.
//   node evidence/fourmeme/run.ts fund  <toolkit .env>   wraps, deposits (needs no price)
//   node evidence/fourmeme/run.ts trade <toolkit .env>   settles batch 1 (ordinary wallets) and 2 (the creator sells to two)
//   node evidence/fourmeme/run.ts open  <toolkit .env>   decrypts, compares with the reference, tests who is refused
// The keys come from .env and from the toolkit's .env, both git-ignored, and are never printed.
// Records evidence/data/fourmeme/deposits.json and trades.json.
import { existsSync, readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';

import { encodePacked, keccak256, type Address, type Hex } from 'viem';

import {
  artifact,
  connect,
  connectKey,
  CUSDC_MOCK,
  envKey,
  publicClient,
  readOnlySdk,
  USDC_MOCK,
  type TxRecord,
} from '../../scripts/lib/chain.ts';
import {
  chainNow,
  decrypt,
  encryptOrder,
  freshBatch,
  sendOrder,
  settleWhenClosed,
  sleep,
  writeJson,
  type Party,
} from '../../scripts/demo/lib.ts';
import { matchBatch, MEME_RULES, type RefOrder } from '../../test/reference/matcher.ts';
import { ACL, KMS_VERIFIER, RATE, zamaAbi, type Launch, type MemeDeployment } from './checks.ts';

const [step, envFile] = process.argv.slice(2);
if (!envFile) throw new Error("Pass the path of the toolkit's .env.");
const json = (name: string) => JSON.parse(readFileSync(`evidence/data/fourmeme/${name}.json`, 'utf8')) as unknown;
const launch = json('launch') as Launch;
const { contracts, finalized } = json('deployment') as MemeDeployment;
if (!finalized) throw new Error('the vault is not finalized');
const vault = { address: contracts.FathomVault, abi: artifact('FathomVault', 'FathomVault.sol').abi };
const market = {
  address: contracts.FathomMemeMarket,
  abi: artifact('FathomMemeMarket', 'meme/FathomMemeMarket.sol').abi,
};
const wrapper = contracts.MemeWrapper;
const erc20 = artifact('MockERC20', 'mocks/MockERC20.sol').abi;
const wrapperAbi = artifact('MemeWrapper', 'meme/MemeWrapper.sol').abi;

const toolkit = parseEnv(readFileSync(envFile, 'utf8'));
const toolkitKey = (name: string): Hex => {
  const key = (toolkit[name] ?? '').trim().replace(/^0x/i, '');
  if (!/^[0-9a-fA-F]{64}$/.test(key)) throw new Error(`${name} is missing or malformed`);
  return `0x${key}`;
};
const creator = await connectKey(toolkitKey('DEPLOYER_PRIVATE_KEY'));
const holder = await connectKey(toolkitKey('BUYER_PRIVATE_KEY'));
const bob = await connect('TRADER_PRIVATE_KEY');
const deployer = await connect('DEPLOYER_PRIVATE_KEY');
// Takes no part in either batch.
const stranger = await connectKey(
  keccak256(encodePacked(['bytes32', 'string'], [envKey('DEPLOYER_PRIVATE_KEY'), 'fathom-helper-0'])),
);
if (creator.account.address !== launch.token.creator) throw new Error("not the creator's key");
const everyone: [string, Party][] = [
  ['creator', creator],
  ['holder', holder],
  ['Bob', bob],
  ['deployer', deployer],
  ['stranger', stranger],
];
const wallets = Object.fromEntries(everyone.map(([n, p]) => [n, p.account.address]));
const allTxs = () => everyone.flatMap(([, p]) => p.log).sort((a, b) => Number(BigInt(a.block) - BigInt(b.block)));

const DEPOSITS = [
  { who: 'holder', p: holder, asset: 'base', units: 5_000n },
  { who: 'creator', p: creator, asset: 'base', units: 3_000n },
  { who: 'Bob', p: bob, asset: 'quote', units: 60_000_000n },
  { who: 'deployer', p: deployer, asset: 'quote', units: 15_000_000n },
] as const;

/** Retries relayer and network failures; a refusal for lack of an access grant is thrown at once. */
const notEntitled = (e: unknown) =>
  e instanceof Error && (e.name === 'NotEntitledError' || /not entitled to decrypt/i.test(e.message));
async function patient<T>(what: string, f: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await f();
    } catch (e) {
      if (notEntitled(e) || attempt >= 10) throw e;
      console.log(`  ${what}: ${String(e).split('\n')[0].slice(0, 110)}; retry ${attempt} in 12 s`);
      await sleep(12_000);
    }
  }
}
const decryptAs = (p: Party, h: Hex, c: Address) => patient('decrypt', () => decrypt(p, h, c));
const refused = (p: Party, h: Hex, c: Address) =>
  decryptAs(p, h, c).then(
    () => false,
    (e: unknown) => {
      if (notEntitled(e)) return true;
      throw e;
    },
  );
if (step === 'fund') {
  for (const { who, p, asset, units } of DEPOSITS) {
    const isBase = asset === 'base';
    const token = isBase ? launch.contracts.FTMEME : USDC_MOCK;
    const wrapped = isBase ? wrapper : CUSDC_MOCK;
    const name = isBase ? 'FTMEME' : 'USDCMock';
    const amount = isBase ? units * RATE : units;
    if (!isBase) await p.send(token, erc20, 'mint', [p.account.address, amount], `${who}: mint ${name} (open faucet)`);
    await p.send(token, erc20, 'approve', [wrapped, amount], `${who}: approve the ${name} wrapper`);
    await p.send(wrapped, wrapperAbi, 'wrap', [p.account.address, amount], `${who}: wrap ${name}`);
    const until = (await chainNow()) + 86_400n;
    await p.send(wrapped, wrapperAbi, 'setOperator', [vault.address, until], `${who}: setOperator(vault)`);
    const { encryptedValues, inputProof } = await patient('encrypt', () =>
      p.sdk.encrypt({
        values: [{ value: units, type: 'euint64' }],
        contractAddress: vault.address,
        userAddress: p.account.address,
      }),
    );
    await p.send(
      vault.address,
      vault.abi,
      'deposit',
      [wrapped, encryptedValues[0], inputProof],
      `${who}: deposit c${name}`,
    );
    writeJson('evidence/data/fourmeme/deposits.json', {
      chainId: 97,
      script: 'evidence/fourmeme/run.ts fund',
      wallets,
      deposits: DEPOSITS.map((d) => ({ who: d.who, asset: d.asset, units: d.units })),
      txs: allTxs(),
    });
  }
  process.exit(0);
}
if (step !== 'trade' && step !== 'open') throw new Error('fund, trade or open');

const TRADES = 'evidence/data/fourmeme/trades.json';
interface Plan {
  who: string;
  p: Party;
  isBuy: boolean;
  size: bigint;
  tick: number;
}
const PLANS: { name: string; orders: Plan[] }[] = [
  {
    name: 'Batch of ordinary wallets',
    orders: [
      { who: 'Bob', p: bob, isBuy: true, size: 6_000n, tick: 25 },
      { who: 'holder', p: holder, isBuy: false, size: 5_000n, tick: 15 },
    ],
  },
  {
    name: 'Batch where the creator sells',
    orders: [
      { who: 'creator', p: creator, isBuy: false, size: 3_000n, tick: 15 },
      { who: 'Bob', p: bob, isBuy: true, size: 2_000n, tick: 25 },
      { who: 'deployer', p: deployer, isBuy: true, size: 1_500n, tick: 25 },
    ],
  },
];
/** What the chain shows of a settled batch. Balance handles are those right after settlement: later ones differ. */
interface Settled {
  name: string;
  batch: string;
  price: string;
  ladder: { basePrice: string; tickSize: string; numTicks: number };
  settleTx: Hex;
  orders: {
    who: string;
    trader: Address;
    id: string;
    isBuy: boolean;
    tx: Hex;
    handles: Hex[];
    vaultHandles: { base: Hex; quote: Hex };
  }[];
}

/** Places the orders in one batch and settles it. Needs the relayer to encrypt, not to decrypt. */
async function settleBatch({ name, orders: plan }: (typeof PLANS)[number]): Promise<Settled> {
  const inputs = await Promise.all(
    plan.map((o) => patient('encrypt', () => encryptOrder(o.p, market, o.size, o.tick))),
  );
  const batch = await freshBatch(market, 120n);
  const placed: Awaited<ReturnType<typeof sendOrder>>[] = [];
  for (const [i, o] of plan.entries()) {
    const label = `${name}, ${o.who}: place ${o.isBuy ? 'buy' : 'sell'} (size, limit encrypted)`;
    const sent = await sendOrder(o.p, label, market, o.isBuy, inputs[i]);
    if (sent.batch !== batch) throw new Error(`order ${sent.id} landed in batch ${sent.batch}, not ${batch}`);
    placed.push(sent);
  }
  const { receipt, price } = await settleWhenClosed(deployer, market, batch, `${name}: settle batch ${batch}`);
  // Read at the settlement's own block: a public RPC node that is behind then fails and is asked again.
  const at = <T>(c: typeof vault, functionName: string, args: readonly unknown[]) =>
    patient(
      functionName,
      () => publicClient.readContract({ ...c, functionName, args, blockNumber: receipt.blockNumber }) as Promise<T>,
    );
  const [basePrice, tickSize, numTicks] = await at<[bigint, bigint, number]>(market, 'batchLadder', [batch]);
  const orders = [];
  for (const [i, o] of plan.entries()) {
    const trader = o.p.account.address;
    orders.push({
      who: o.who,
      trader,
      id: placed[i].id.toString(),
      isBuy: o.isBuy,
      tx: placed[i].hash,
      handles: await at<Hex[]>(market, 'orderHandles', [placed[i].id]),
      vaultHandles: {
        base: await at<Hex>(vault, 'balanceOf', [trader, wrapper]),
        quote: await at<Hex>(vault, 'balanceOf', [trader, CUSDC_MOCK]),
      },
    });
  }
  return {
    name,
    batch: batch.toString(),
    price: price.toString(),
    ladder: { basePrice: basePrice.toString(), tickSize: tickSize.toString(), numTicks },
    settleTx: receipt.transactionHash,
    orders,
  };
}

if (step === 'trade') {
  const saved = existsSync(TRADES)
    ? (json('trades') as { batches: Settled[]; txs: TxRecord[] })
    : { batches: [], txs: [] };
  const batches = [...saved.batches];
  for (const plan of PLANS.slice(batches.length)) {
    batches.push(await settleBatch(plan));
    writeJson(TRADES, {
      chainId: 97,
      runAt: new Date().toISOString(),
      label: "Test token, no value: launched with OpenFour's official developer toolkit, on our own testnet fork.",
      script: 'evidence/fourmeme/run.ts trade, then open',
      market: market.address,
      wallets,
      batches,
      txs: [...saved.txs, ...allTxs()],
    });
  }
  process.exit(0);
}

// open: every trader decrypts, and every fill and balance is compared with the plain matcher.
const file = json('trades') as { batches: Settled[]; txs: TxRecord[] };
if (file.batches.length !== PLANS.length) throw new Error('settle both batches first');
const balances = new Map<string, bigint>(
  DEPOSITS.map(({ p, asset, units }) => [`${p.account.address}:${asset}`, units]),
);
const openedBatches = [];
for (const [b, plan] of PLANS.entries()) {
  const got = file.batches[b];
  const ladder = {
    basePrice: BigInt(got.ladder.basePrice),
    tickSize: BigInt(got.ladder.tickSize),
    numTicks: got.ladder.numTicks,
  };
  const orders: RefOrder[] = plan.orders.map((o) => ({
    trader: o.p.account.address,
    isBuy: o.isBuy,
    size: o.size,
    tick: o.tick,
  }));
  const want = matchBatch(ladder, orders, BigInt(got.price) * 10n ** 8n, balances, MEME_RULES);
  const rows = [];
  for (const [i, o] of plan.orders.entries()) {
    const seen = got.orders[i];
    const value = (h: Hex, c: Address) => (BigInt(h) === 0n ? Promise.resolve(0n) : decryptAs(o.p, h, c));
    const fill = await value(seen.handles[3], market.address);
    const base = await value(seen.vaultHandles.base, vault.address);
    const quote = await value(seen.vaultHandles.quote, vault.address);
    const equal =
      fill === want[i].fill &&
      base === (balances.get(`${o.p.account.address}:base`) ?? 0n) &&
      quote === (balances.get(`${o.p.account.address}:quote`) ?? 0n);
    console.log(
      `${got.name}, ${o.who}: fill ${fill}, vault ${base} units and ${quote}, equal to the reference: ${equal}`,
    );
    rows.push({
      ...seen,
      recorded: { size: o.size, limitTick: o.tick, fill, vaultBase: base, vaultQuote: quote, matchesReference: equal },
    });
  }
  openedBatches.push({ ...got, orders: rows });
}
const [first, second] = openedBatches;

// Who can decrypt what. The public SDK below has no account at all.
const publicSdk = readOnlySdk();
const isPublic = (h: Hex) =>
  publicClient.readContract({ address: ACL, abi: zamaAbi, functionName: 'isAllowedForDecryption', args: [h] });
const checks: { check: string; ok: boolean }[] = [];
const expect = (check: string, ok: boolean) => {
  checks.push({ check, ok });
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${check}`);
};
const sale = second.orders[0];
const opened = await patient('public decrypt', () => publicSdk.decryption.decryptPublicValues([sale.handles[3]]));
const publicFill = BigInt(opened.clearValues[sale.handles[3]] as bigint | number);
expect(
  `with no wallet, anyone decrypts the creator's fill: ${publicFill} units`,
  publicFill === sale.recorded.fill && publicFill > 0n,
);
const proof = {
  handle: sale.handles[3],
  value: publicFill,
  abiEncoded: opened.abiEncodedClearValues,
  decryptionProof: opened.decryptionProof,
};
const { result: signed } = await publicClient.simulateContract({
  address: KMS_VERIFIER,
  abi: zamaAbi,
  functionName: 'verifyDecryptionEIP712KMSSignatures',
  args: [[proof.handle], proof.abiEncoded, proof.decryptionProof],
});
expect("Zama's KMS verifier accepts the signatures on that value", signed);
for (const [i, what] of ['size', 'limit', 'lock'].entries())
  expect(`the creator's ${what} is not public`, !(await isPublic(sale.handles[i])));
for (const o of [...second.orders.slice(1), ...first.orders]) {
  const label = `${o.who}'s fill of order ${o.id}`;
  expect(`${label} is not public`, !(await isPublic(o.handles[3])));
  expect(`the stranger is refused ${label}`, await refused(stranger, o.handles[3], market.address));
}
for (const o of second.orders.slice(1))
  expect(`the creator is refused ${o.who}'s fill`, await refused(creator, o.handles[3], market.address));
expect(
  'the relayer refuses to decrypt a buyer fill publicly',
  await publicSdk.decryption.decryptPublicValues([second.orders[1].handles[3]]).then(
    () => false,
    (e: unknown) => {
      console.log(`  refusal: ${String(e).split('\n')[0].slice(0, 200)}`);
      return true;
    },
  ),
);
const matched = [...first.orders, ...second.orders].every((o) => o.recorded.matchesReference);
expect('every fill and vault balance equals the plain reference matcher', matched);

writeJson(TRADES, {
  ...file,
  openedAt: new Date().toISOString(),
  note: 'Everything under "recorded" was decrypted by the wallets that own it: nobody else can check it. The rest is public.',
  batches: [first, second],
  creatorFill: proof,
  checks,
});
process.exit(checks.every((c) => c.ok) ? 0 : 1);
