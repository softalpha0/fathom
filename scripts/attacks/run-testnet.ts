// pnpm attacks:testnet: runs PRD attacks 3 to 12 against the live vault and market on BSC testnet, in one batch,
// and records each in evidence/data/testnet/attacks-<start time>.json. `pnpm verify` re-checks every transaction
// and re-runs every recorded eth_call.
//
// Wallets: Alice (DEPLOYER_PRIVATE_KEY), Bob (TRADER_PRIVATE_KEY) and helpers 0 to 3, derived from the deployer key
// as in scripts/demo (never printed). Roles: Bob is the whale buyer; Alice sells and grants an auditor; helper 0
// probes with dust; helper 1 oversells; helper 2 is Alice's auditor; helper 3 cancels before settlement and is
// the stranger for the ACL checks.
//
// An attack that must fail is sent as a real transaction with a fixed gas limit, so the revert is on chain; the
// expected error is read first with eth_call. Attack 8 is a read: finalized(), owner() and eth_calls that revert.
import type { Abi, Address, Hex, TransactionReceipt } from 'viem';
import {
  BaseError,
  ContractFunctionRevertedError,
  encodeAbiParameters,
  encodeFunctionData,
  isAddressEqual,
  keccak256,
  parseEventLogs,
  zeroAddress,
} from 'viem';

import {
  chainNow,
  decrypt,
  deposit,
  encryptOrder,
  eventArgs,
  feedAnswer,
  freshBatch,
  helpers,
  loadDeployment,
  marketAbi,
  parties,
  read,
  sendOrder,
  sleep,
  settleWhenClosed,
  TOKENS,
  vaultAbi,
  withdraw,
  writeJson,
  type Party,
} from '../demo/lib.ts';
import { publicClient } from '../lib/chain.ts';
import { decodePlaceOrder, findPlain, looksLikeHandle, type Haystack, type Needle } from '../lib/leaks.ts';

const UNIT = 1_000_000n; // 1 token, 6 decimals
const SIZE = 1_234_567n; // the whale's order: 1.234567 cWBNBMock, a value nothing else in the run shares
const LIMIT = 9; // the whale's limit tick
const DUST = 999n; // MIN_SIZE - 1
const startedAt = new Date().toISOString();
const OUT = `evidence/data/testnet/attacks-${startedAt.slice(0, 16).replace(/:/g, '')}.json`;

interface TxRec {
  label: string;
  hash: Hex;
  gasUsed: string;
  block: string;
  status: 'success' | 'reverted';
}
interface CallRec {
  label: string;
  from: Address;
  to: Address;
  data: Hex;
  expectError: string;
  observed: string;
}
interface Attack {
  number: number;
  name: string;
  expected: string;
  observed: string[];
  held: boolean;
  txs: TxRec[];
  calls: CallRec[];
}

const { alice, bob } = await parties();
const [h0, h1, h2, h3] = await helpers(alice, 4);
const { vault, market } = loadDeployment();
const parts: [string, Party][] = [
  ['Alice', alice],
  ['Bob', bob],
  ['helper 0', h0],
  ['helper 1', h1],
  ['helper 2 (auditor)', h2],
  ['helper 3', h3],
];
const nameOf = (p: Party) => parts.find(([, q]) => q === p)?.[0] ?? '?';

const attacks = new Map<number, Attack>();
function attack(number: number, name: string, expected: string): Attack {
  const a = { number, name, expected, observed: [], held: true, txs: [], calls: [] };
  attacks.set(number, a);
  return a;
}
const a3 = attack(
  3,
  'Prober places a dust order',
  'Effective size 0 below MIN_SIZE: fills 0 with a counterparty there',
);
const a4 = attack(
  4,
  'Order larger than the balance',
  'Locked amount clamped to the balance; no revert; withdrawing locked funds gets 0',
);
const a5 = attack(5, 'Settle twice, or before the window closes', 'Reverts on the public batch state');
const a6 = attack(6, 'Cancel and fill race', 'Cancel first: skipped at settlement. Settle first: the cancel reverts');
const a7 = attack(7, "Decrypt another trader's handles", 'The relayer refuses: no ACL grant');
const a8 = attack(8, 'Rogue market after finalize', 'Vault finalised, owner zero; setMarket and addToken revert');
const a9 = attack(9, 'Slot spam: a second order on one side', 'Reverts with OneOrderPerSide');
const a10 = attack(
  10,
  'Auditor tries to withdraw',
  'Reads what was granted; every move-funds attempt fails; revoke stops new reads',
);
const a11 = attack(
  11,
  'Mempool watcher reads a pending order',
  'Size and limit only as ciphertext handles and an input proof',
);
const a12 = attack(
  12,
  "Copy-trader tracks a whale's fills",
  'Fill and balance change not in any vault or market event, getter or storage slot',
);

const check = (a: Attack, ok: boolean, what: string) => {
  a.observed.push(`${ok ? 'ok' : 'FAILED'}: ${what}`);
  if (!ok) a.held = false;
  console.log(`  attack ${a.number} ${ok ? 'ok' : 'FAILED'}: ${what}`);
};
const recordOk = (a: Attack, r: TransactionReceipt, label: string) =>
  a.txs.push({
    label,
    hash: r.transactionHash,
    gasUsed: r.gasUsed.toString(),
    block: r.blockNumber.toString(),
    status: r.status,
  });

/**
 * The newest block any of this run's receipts is in. Reads are pinned to it: public RPCs balance load across
 * nodes, and a node a block behind answers from old state. Pinned, such a node errors instead, and we retry.
 */
let seenBlock = 0n;
const seen = (block: bigint | string) => {
  if (BigInt(block) > seenBlock) seenBlock = BigInt(block);
};
/** The chain head, or our newest receipt's block if the node answering is behind it. Full nodes keep state only for
 * recent blocks, so reads follow the head rather than a block from minutes ago. */
async function lastBlock() {
  for (const [, p] of parts) for (const t of p.log) seen(t.block);
  const head = await publicClient.getBlockNumber({ cacheTime: 0 });
  return head > seenBlock ? head : seenBlock;
}
async function pinned<T>(fn: (blockNumber: bigint) => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await fn(await lastBlock());
    } catch (e) {
      if (attempt >= 10) throw e;
      await sleep(3_000);
    }
  }
}
const readAt = <T>(c: { address: Address; abi: Abi }, functionName: string, args: readonly unknown[] = []) =>
  pinned(
    async (blockNumber) =>
      (await publicClient.readContract({ address: c.address, abi: c.abi, functionName, args, blockNumber })) as T,
  );

/** The custom error name an eth_call reverts with at `blockNumber` (default: pinned), or 'no revert'. */
async function revertName(
  from: Address,
  to: Address,
  abi: Abi,
  functionName: string,
  args: readonly unknown[],
  at?: bigint,
) {
  for (let attempt = 1; ; attempt++) {
    try {
      await publicClient.simulateContract({
        account: from,
        address: to,
        abi,
        functionName,
        args,
        blockNumber: at ?? (await lastBlock()),
      });
      return 'no revert';
    } catch (e) {
      const err = e instanceof BaseError ? e.walk((x) => x instanceof ContractFunctionRevertedError) : undefined;
      if (err instanceof ContractFunctionRevertedError) return err.data?.errorName ?? err.reason ?? 'revert';
      if (attempt >= 10) return `error: ${(e as Error).message.split('\n')[0]}`;
      await sleep(3_000); // the node has not got this block yet
    }
  }
}

/**
 * Sends a call that must revert, with a fixed gas limit (no simulation first), then reads the error it reverts with
 * by eth_call at the block it was mined in.
 */
async function mustRevert(
  a: Attack,
  p: Party,
  to: Address,
  abi: Abi,
  functionName: string,
  args: readonly unknown[],
  label: string,
  expectError: string,
) {
  const hash = await p.walletClient.writeContract({ address: to, abi, functionName, args, gas: 1_000_000n });
  const r = await publicClient.waitForTransactionReceipt({ hash });
  seen(r.blockNumber);
  const err = await revertName(p.account.address, to, abi, functionName, args, r.blockNumber);
  console.log(`${label}: ${r.status} (${err}), https://testnet.bscscan.com/tx/${hash}`);
  a.txs.push({ label, hash, gasUsed: r.gasUsed.toString(), block: r.blockNumber.toString(), status: r.status });
  check(a, r.status === 'reverted' && err === expectError, `${label}: tx reverted, eth_call error ${err}`);
}

/** An eth_call that must revert with `expectError`; recorded so verify can re-run it. */
async function mustRevertCall(
  a: Attack,
  from: Address,
  to: Address,
  abi: Abi,
  functionName: string,
  args: readonly unknown[],
  label: string,
  expectError: string,
) {
  const observed = await revertName(from, to, abi, functionName, args);
  a.calls.push({ label, from, to, data: encodeFunctionData({ abi, functionName, args }), expectError, observed });
  check(a, observed === expectError, `${label}: eth_call reverts with ${observed}`);
}

/** The relayer's answer when the ACL has no grant for this account. Only this counts as a refusal. */
const isNotEntitled = (e: unknown) =>
  e instanceof Error && (e.name === 'NotEntitledError' || /not entitled to decrypt/i.test(e.message));

/** Decrypts as `p`, retrying network failures (the relayer is a remote service); a refusal is thrown at once. */
async function decryptAs(p: Party, h: Hex, c: Address): Promise<bigint> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await decrypt(p, h, c);
    } catch (e) {
      if (isNotEntitled(e) || attempt >= 8) throw e;
      console.log(`  decrypt failed (${(e as Error).message.split('\n')[0].slice(0, 80)}); retry ${attempt} in 15 s`);
      await sleep(15_000);
    }
  }
}

/** True only if the relayer refuses for lack of an ACL grant; any other failure is not a refusal and is thrown. */
async function denied(p: Party, h: Hex, c: Address) {
  try {
    await decryptAs(p, h, c);
    return false;
  } catch (e) {
    if (isNotEntitled(e)) return true;
    throw e;
  }
}
const orderHandles = (id: bigint) => readAt<[Hex, Hex, Hex, Hex]>(market, 'orderHandles', [id]);
const balanceHandle = (p: Party, asset: 'base' | 'quote') =>
  readAt<Hex>(vault, 'balanceOf', [p.account.address, TOKENS[asset].wrapper]);
/** A vault balance as its owner decrypts it; 0 if never written. */
const balanceOf = async (p: Party, asset: 'base' | 'quote') => {
  const h = await balanceHandle(p, asset);
  return BigInt(h) === 0n ? 0n : decryptAs(p, h, vault.address);
};

// ------------------------------------------------------------------ attack 8: read-only, before anything else
{
  const finalized = await read<boolean>(vault, 'finalized');
  const owner = await read<Address>(vault, 'owner');
  check(a8, finalized, 'vault.finalized() is true');
  check(a8, owner === zeroAddress, `vault.owner() is ${owner}`);
  for (const [fn, args] of [
    ['setMarket', [alice.account.address, true]],
    ['setMarket', [market.address, false]],
    ['addToken', [alice.account.address]],
  ] as const) {
    await mustRevertCall(
      a8,
      alice.account.address,
      vault.address,
      vaultAbi,
      fn,
      args,
      `former owner calls vault.${fn}(${args.join(', ')})`,
      'OwnableUnauthorizedAccount',
    );
  }
}

// ------------------------------------------------------------------ deposits
const ladderTop = async () => {
  const answer = await feedAnswer();
  return answer / 10n ** 8n + 2n * 10n; // above the top tick of any ladder centred on the feed
};
const TOP = await ladderTop();
const DEPOSIT = SIZE * TOP + 4_321n; // the whale's quote deposit, distinctive
console.log(`whale size ${SIZE}, quote deposit ${DEPOSIT}`);
seen(await publicClient.getBlockNumber());
const start = new Map<Party, { base: bigint; quote: bigint }>();
for (const [name, p] of parts) {
  start.set(p, { base: await balanceOf(p, 'base'), quote: await balanceOf(p, 'quote') });
  console.log(
    `${name} starts with vault balances ${JSON.stringify(start.get(p), (_k, v: unknown) => (typeof v === 'bigint' ? v.toString() : v))}`,
  );
}
const startOf = (p: Party, asset: 'base' | 'quote') => start.get(p)?.[asset] ?? 0n;
// Helper 1 sells more than its whole balance after its deposit.
const h1Balance = startOf(h1, 'base') + UNIT;
const OVER = h1Balance + 4n * UNIT;
await deposit(alice, 'Alice', vault, 'base', SIZE);
await deposit(bob, 'Bob', vault, 'quote', DEPOSIT);
await deposit(h0, 'helper 0', vault, 'base', DUST);
await deposit(h1, 'helper 1', vault, 'base', UNIT);
await deposit(h3, 'helper 3', vault, 'base', UNIT);

// Attack 10 setup: Alice grants helper 2 before she trades.
recordOk(
  a10,
  await alice.send(vault.address, vaultAbi, 'grantAuditor', [h2.account.address], 'Alice: grantAuditor(helper 2)'),
  'Alice: grantAuditor(helper 2)',
);

// ------------------------------------------------------------------ one batch
const enc = {
  dust: await encryptOrder(h0, market, DUST, 0),
  alice: await encryptOrder(alice, market, SIZE, 0),
  over: await encryptOrder(h1, market, OVER, 0),
  cancel: await encryptOrder(h3, market, UNIT, 0),
  whale: await encryptOrder(bob, market, SIZE, LIMIT),
  second: await encryptOrder(bob, market, UNIT, LIMIT),
};
const batch = await freshBatch(market, 240n);
const dust = await sendOrder(h0, 'helper 0: sell dust (999)', market, false, enc.dust);
const sell = await sendOrder(alice, `Alice: sell ${SIZE}`, market, false, enc.alice);
const over = await sendOrder(h1, `helper 1: sell ${OVER} with a balance of ${h1Balance}`, market, false, enc.over);
const toCancel = await sendOrder(h3, 'helper 3: sell 1', market, false, enc.cancel);
const whale = await sendOrder(bob, `Bob: buy ${SIZE} at tick ${LIMIT}`, market, true, enc.whale);
for (const o of [dust, sell, over, toCancel, whale])
  if (o.batch !== batch) throw new Error(`order ${o.id} left batch ${batch}`);

// 3, 4, 6: the receipts of the orders.
const rec = async (a: Attack, hash: Hex, label: string) =>
  recordOk(a, await publicClient.getTransactionReceipt({ hash }), label);
await rec(a3, dust.hash, 'helper 0: sell dust (999)');
await rec(a3, sell.hash, `Alice: sell ${SIZE}`);
await rec(a4, over.hash, `helper 1: sell ${OVER} with a balance of ${h1Balance}`);
await rec(a6, toCancel.hash, 'helper 3: sell 1');
await rec(a11, whale.hash, `Bob: buy ${SIZE} at tick ${LIMIT}`);

const tok = (v: bigint) => `${v / UNIT}.${(v % UNIT).toString().padStart(6, '0')}`;

// 4: the lock is clamped to the balance, and the locked funds cannot be withdrawn.
const [, , overLocked] = await orderHandles(over.id);
const h1Locked = await decryptAs(h1, overLocked, market.address);
check(a4, h1Locked === h1Balance, `helper 1 asked to sell ${tok(OVER)} and locked ${tok(h1Locked)}: its whole balance`);
await withdraw(h1, 'helper 1', vault, 'base', OVER);
a4.txs.push(...h1.log.filter((t) => t.label.includes('withdraw')).map((t) => ({ ...t, status: 'success' as const })));
const h1AfterWithdraw = await balanceOf(h1, 'base');
check(
  a4,
  h1AfterWithdraw === 0n,
  `withdrawing ${tok(OVER)} while all of it is locked: balance ${tok(h1AfterWithdraw)}, nothing came out`,
);

// 6: cancel first.
const cancelReceipt = await h3.send(market.address, marketAbi, 'cancelOrder', [toCancel.id], 'helper 3: cancelOrder');
recordOk(a6, cancelReceipt, 'helper 3: cancelOrder (before settlement)');
const h3AfterCancel = await balanceOf(h3, 'base');
check(
  a6,
  h3AfterCancel === startOf(h3, 'base') + UNIT,
  `after the cancel helper 3 has its 1.000000 back (balance ${tok(h3AfterCancel)})`,
);

// 9: a second buy from Bob in the same batch.
await mustRevert(
  a9,
  bob,
  market.address,
  marketAbi,
  'placeOrder',
  [true, ...enc.second.encryptedValues, enc.second.inputProof],
  'Bob: second buy in the same batch',
  'OneOrderPerSide',
);

// 10: the auditor tries to cancel Alice's order.
await mustRevert(
  a10,
  h2,
  market.address,
  marketAbi,
  'cancelOrder',
  [sell.id],
  "helper 2 (auditor): cancelOrder(Alice's order)",
  'NotTrader',
);

// 5: settle while the window is open.
if ((await read<bigint>(market, 'batchClosesAt', [batch])) > (await chainNow()) + 20n)
  await mustRevert(
    a5,
    h0,
    market.address,
    marketAbi,
    'settle',
    [batch],
    'helper 0: settle while the batch is open',
    'BatchStillOpen',
  );

// ------------------------------------------------------------------ settle
const { receipt: settled, price } = await settleWhenClosed(h0, market, batch, `helper 0: settle batch ${batch}`);
recordOk(a5, settled, `helper 0: settle batch ${batch}`);
console.log(`batch ${batch} settled at $${price}`);

// 5: settle again.
await mustRevert(
  a5,
  h0,
  market.address,
  marketAbi,
  'settle',
  [batch],
  'helper 0: settle the same batch again',
  'BatchAlreadySettled',
);

// 6: settle first, then cancel.
await mustRevert(
  a6,
  alice,
  market.address,
  marketAbi,
  'cancelOrder',
  [sell.id],
  'Alice: cancelOrder after settlement',
  'BatchAlreadySettled',
);
const [, , , cancelledFill] = await orderHandles(toCancel.id);
check(a6, BigInt(cancelledFill) === 0n, 'the cancelled order has no fill handle: settlement skipped it');
const h3AfterSettle = await balanceOf(h3, 'base');
check(a6, h3AfterSettle === h3AfterCancel, `after settlement helper 3 still has ${tok(h3AfterSettle)}: refunded once`);

// 3: the dust order fills 0 though a buyer was there; the honest orders fill in full.
const fillOf = async (p: Party, id: bigint) => decryptAs(p, (await orderHandles(id))[3], market.address);
check(a3, (await fillOf(h0, dust.id)) === 0n, 'dust order (999, first in time priority) fills 0');
check(a3, (await fillOf(alice, sell.id)) === SIZE, `Alice's sell fills ${SIZE} in full`);
check(a3, (await fillOf(bob, whale.id)) === SIZE, `Bob's buy fills ${SIZE}: there was liquidity`);
const h0After = await balanceOf(h0, 'base');
check(
  a3,
  h0After === startOf(h0, 'base') + DUST,
  `helper 0 keeps its 999: base balance ${h0After} = start ${startOf(h0, 'base')} + 999`,
);

// 4: after settlement the overdraft order is refunded.
check(a4, (await fillOf(h1, over.id)) === 0n, 'helper 1 fills 0 (Alice was first in time)');
const h1After = await balanceOf(h1, 'base');
check(a4, h1After === h1Balance, `after settlement helper 1 has its ${tok(h1After)} back`);

// 7: the counterparty and a stranger cannot decrypt Alice's handles.
{
  const [size, limit, locked, fill] = await orderHandles(sell.id);
  const bal = [await balanceHandle(alice, 'base'), await balanceHandle(alice, 'quote')];
  for (const p of [bob, h3]) {
    for (const h of [size, limit, locked, fill])
      check(a7, await denied(p, h, market.address), `${nameOf(p)} is refused Alice's order handle ${h.slice(0, 10)}…`);
    for (const h of bal)
      check(a7, await denied(p, h, vault.address), `${nameOf(p)} is refused Alice's balance handle ${h.slice(0, 10)}…`);
  }
  check(a7, (await decryptAs(alice, fill, market.address)) === SIZE, 'positive control: Alice decrypts her own fill');
}

// 10: the auditor reads what it was granted, and cannot move funds.
{
  const [, limit, locked, fill] = await orderHandles(sell.id);
  const quoteBefore = await balanceHandle(alice, 'quote');
  const aliceQuote = await decryptAs(alice, quoteBefore, vault.address);
  check(
    a10,
    (await decryptAs(h2, quoteBefore, vault.address)) === aliceQuote,
    `helper 2 decrypts Alice's quote balance (${aliceQuote})`,
  );
  check(a10, (await decryptAs(h2, fill, market.address)) === SIZE, `helper 2 decrypts Alice's fill (${SIZE})`);
  check(a10, await denied(h2, limit, market.address), "helper 2 is refused Alice's limit");
  check(a10, await denied(h2, locked, market.address), "helper 2 is refused Alice's locked amount");

  await withdraw(h2, 'helper 2 (auditor)', vault, 'quote', aliceQuote);
  a10.txs.push(
    ...h2.log.filter((t) => t.label.includes('withdraw')).map((t) => ({ ...t, status: 'success' as const })),
  );
  check(
    a10,
    (await decryptAs(alice, await balanceHandle(alice, 'quote'), vault.address)) === aliceQuote,
    "helper 2's withdraw acts on its own empty balance: Alice's balance is unchanged",
  );
  await mustRevert(
    a10,
    h2,
    vault.address,
    vaultAbi,
    'lock',
    [alice.account.address, TOKENS.quote.wrapper, quoteBefore],
    'helper 2 (auditor): vault.lock(Alice)',
    'NotMarket',
  );
  await mustRevert(
    a10,
    h2,
    vault.address,
    vaultAbi,
    'credit',
    [h2.account.address, TOKENS.quote.wrapper, quoteBefore],
    'helper 2 (auditor): vault.credit(itself)',
    'NotMarket',
  );

  recordOk(
    a10,
    await alice.send(vault.address, vaultAbi, 'revokeAuditor', [h2.account.address], 'Alice: revokeAuditor(helper 2)'),
    'Alice: revokeAuditor(helper 2)',
  );
  await withdraw(alice, 'Alice', vault, 'quote', 1n);
  a10.txs.push(
    ...alice.log
      .filter((t) => t.label === 'Alice: withdraw cUSDCMock')
      .map((t) => ({ ...t, status: 'success' as const })),
  );
  const quoteAfter = await balanceHandle(alice, 'quote');
  check(a10, await denied(h2, quoteAfter, vault.address), "after the revoke helper 2 is refused Alice's new balance");
  check(
    a10,
    (await decryptAs(h2, quoteBefore, vault.address)) === aliceQuote,
    'a value allowed before the revoke still decrypts for helper 2 (the ACL cannot take back a grant)',
  );
}

// 11: the whale's placeOrder, as broadcast and as mined.
{
  const tx = await publicClient.getTransaction({ hash: whale.hash });
  const r = await publicClient.getTransactionReceipt({ hash: whale.hash });
  const d = decodePlaceOrder(tx.input);
  check(
    a11,
    looksLikeHandle(d.size, 97) && looksLikeHandle(d.limit, 97),
    `calldata size and limit are ciphertext handles (${d.size.slice(0, 18)}…, ${d.limit.slice(0, 18)}…)`,
  );
  check(a11, (d.inputProof.length - 2) / 2 > 0, `an input proof of ${(d.inputProof.length - 2) / 2} bytes is attached`);
  const needles: Needle[] = [
    { name: 'size', value: SIZE, kind: 'uint64' },
    { name: 'limit', value: BigInt(LIMIT), kind: 'uint8' },
  ];
  const hay: Haystack[] = [
    { where: 'raw calldata', hex: tx.input },
    ...r.logs.map((l, i) => ({ where: `log ${i} (${l.address})`, hex: l.data + l.topics.join('') })),
  ];
  const hits = findPlain(hay, needles);
  check(
    a11,
    hits.length === 0,
    `size ${SIZE} and limit ${LIMIT} appear nowhere in the raw calldata or the ${r.logs.length} logs${hits.length ? `: ${JSON.stringify(hits)}` : ''}`,
  );
  const handles = await orderHandles(whale.id);
  check(
    a11,
    handles.every((h) => looksLikeHandle(h, 97)),
    'orderHandles returns four ciphertext handles',
  );
  const control = findPlain(hay, [{ name: 'Bob', value: BigInt(bob.account.address), kind: 'uint64' }]);
  check(a11, control.length > 0, "control: the same search finds a plain value that is there (Bob's address)");
}

// 12: everything public about the vault and the market after the whale's fill.
try {
  const cost = SIZE * price;
  const locked =
    SIZE *
    (await read<[bigint, bigint, number]>(market, 'batchLadder', [batch]).then(([b, t, n]) => b + t * BigInt(n - 1)));
  const bobQuote = await balanceOf(bob, 'quote');
  const bobAfter = startOf(bob, 'quote') + DEPOSIT - cost;
  check(
    a12,
    bobQuote === bobAfter,
    `ground truth, decrypted by Bob: quote balance ${bobQuote} = start ${startOf(bob, 'quote')} + deposit ${DEPOSIT} - cost ${cost}`,
  );
  // Every log the vault and the market emitted in every transaction of this run, from the receipts. (The bnbchain
  // RPCs refuse address-filtered eth_getLogs at any range, so the logs are read from each receipt instead.)
  const logs = [];
  for (const t of allTxs()) {
    const r = await publicClient.getTransactionReceipt({ hash: t.hash });
    logs.push(
      ...r.logs.filter((l) => isAddressEqual(l.address, vault.address) || isAddressEqual(l.address, market.address)),
    );
  }
  const getters: Haystack[] = [];
  for (const id of [dust.id, sell.id, over.id, toCancel.id, whale.id]) {
    getters.push({ where: `orderHandles(${id})`, hex: (await orderHandles(id)).join('') });
    getters.push({
      where: `orderInfo(${id})`,
      hex: JSON.stringify(await read<unknown>(market, 'orderInfo', [id]), word),
    });
  }
  getters.push({
    where: `batchInfo(${batch})`,
    hex: JSON.stringify(await read<unknown>(market, 'batchInfo', [batch]), word),
  });
  for (const p of [bob, alice])
    for (const asset of ['base', 'quote'] as const)
      getters.push({ where: `balanceOf(${nameOf(p)}, ${asset})`, hex: await balanceHandle(p, asset) });

  // Storage: the slots behind balances and orders, found by matching a getter's handle, then every slot of them.
  const slotOf = (key: Hex, p: bigint) =>
    keccak256(encodeAbiParameters([{ type: 'bytes32' }, { type: 'uint256' }], [key, p]));
  const pad = (a: Address): Hex => `0x${a.slice(2).toLowerCase().padStart(64, '0')}`;
  const at = (address: Address, slot: Hex | bigint) =>
    publicClient
      .getStorageAt({ address, slot: typeof slot === 'bigint' ? `0x${slot.toString(16)}` : slot })
      .then((v) => v ?? '0x');
  const storage: Haystack[] = [];
  for (let s = 0n; s < 16n; s++)
    storage.push(
      { where: `vault slot ${s}`, hex: await at(vault.address, s) },
      { where: `market slot ${s}`, hex: await at(market.address, s) },
    );
  let balancesSlot: bigint | undefined;
  const bobQuoteHandle = await balanceHandle(bob, 'quote');
  for (let p = 0n; p < 16n && balancesSlot === undefined; p++)
    if (
      (await at(vault.address, slotOf(pad(TOKENS.quote.wrapper), BigInt(slotOf(pad(bob.account.address), p))))) ===
      bobQuoteHandle
    )
      balancesSlot = p;
  check(
    a12,
    balancesSlot !== undefined,
    `found the vault's balance mapping at slot ${balancesSlot}: its value equals balanceOf(Bob, quote)`,
  );
  if (balancesSlot !== undefined)
    for (const p of [bob, alice])
      for (const asset of ['base', 'quote'] as const)
        storage.push({
          where: `vault _balances[${nameOf(p)}][${asset}]`,
          hex: await at(
            vault.address,
            slotOf(pad(TOKENS[asset].wrapper), BigInt(slotOf(pad(p.account.address), balancesSlot))),
          ),
        });
  let ordersBase: bigint | undefined;
  const [whaleSize] = await orderHandles(whale.id);
  for (let p = 0n; p < 16n && ordersBase === undefined; p++) {
    const base = BigInt(keccak256(encodeAbiParameters([{ type: 'uint256' }], [p])));
    if ((await at(market.address, base + whale.id * 5n + 1n)) === whaleSize) ordersBase = base;
  }
  check(
    a12,
    ordersBase !== undefined,
    "found the market's order array: the slot after the whale's header equals its size handle",
  );
  if (ordersBase !== undefined)
    for (const id of [sell.id, whale.id])
      for (let k = 0n; k < 5n; k++)
        storage.push({
          where: `market order ${id} word ${k}`,
          hex: await at(market.address, ordersBase + id * 5n + k),
        });

  const settleTx = await publicClient.getTransaction({ hash: settled.transactionHash });
  const hay: Haystack[] = [
    ...logs.map((l, i) => ({ where: `vault/market log ${i}`, hex: l.data + l.topics.join('') })),
    ...settled.logs.map((l, i) => ({ where: `settle tx log ${i} (${l.address})`, hex: l.data + l.topics.join('') })),
    { where: 'settle calldata', hex: settleTx.input },
    ...getters,
    ...storage,
  ];
  const hits = findPlain(hay, [
    { name: 'fill', value: SIZE, kind: 'uint64' },
    { name: 'quote paid', value: cost, kind: 'uint64' },
    { name: 'quote locked', value: locked, kind: 'uint64' },
    { name: 'quote refunded', value: locked - cost, kind: 'uint64' },
    { name: 'quote balance after', value: bobAfter, kind: 'uint64' },
  ]);
  check(
    a12,
    hits.length === 0,
    `fill, cost, lock, refund and balance after appear nowhere in ${logs.length} vault/market logs, the settle transaction, ${getters.length} getters or ${storage.length} storage words${hits.length ? `: ${JSON.stringify(hits)}` : ''}`,
  );

  // What the observer does learn: this list matches README "What still leaks".
  const events = parseEventLogs({ abi: [...marketAbi, ...vaultAbi], logs });
  const bobPlaced = events.find(
    (e) => e.eventName === 'OrderPlaced' && isAddressEqual((e.args as { trader: Address }).trader, bob.account.address),
  );
  const bobDeposit = events.find(
    (e) => e.eventName === 'Deposited' && isAddressEqual((e.args as { trader: Address }).trader, bob.account.address),
  );
  check(a12, !!bobPlaced, 'seen: Bob took part in the batch (OrderPlaced names him)');
  check(a12, (bobPlaced?.args as { isBuy?: boolean } | undefined)?.isBuy === true, 'seen: his side (buy)');
  check(a12, eventArgs(settled, 'BatchSettled').price === price, `seen: the batch price ($${price})`);
  check(a12, !!bobDeposit, 'seen: he deposited into the vault, and which token');
} catch (e) {
  // Keep the record of everything else: attack 12 is marked not held, with the error.
  check(a12, false, `the run stopped in attack 12: ${(e as Error).message.split('\n')[0]}`);
}

writeJson(OUT, {
  chainId: 97,
  startedAt,
  finishedAt: new Date().toISOString(),
  script: 'scripts/attacks/run-testnet.ts',
  vault: vault.address,
  market: market.address,
  batch,
  price,
  wallets: Object.fromEntries(parts.map(([n, p]) => [n, p.account.address])),
  // Vault balances each wallet had from earlier runs, decrypted by its owner: the checks are on the change.
  startingBalances: Object.fromEntries(parts.map(([n, p]) => [n, start.get(p)])),
  held: [...attacks.values()].filter((a) => a.held).length,
  of: attacks.size,
  attacks: [...attacks.values()],
  // Every transaction of the run, setup included, for pnpm verify.
  txs: allTxs(),
});
const failed = [...attacks.values()].filter((a) => !a.held);
console.log(`\n${attacks.size - failed.length} of ${attacks.size} attacks held on BSC testnet`);
if (failed.length) {
  console.log(`did not hold: ${failed.map((a) => a.number).join(', ')}`);
  process.exit(1);
}

/** Each attack's transactions, then every other transaction the wallets sent in the run (deposits, setup). */
function allTxs(): TxRec[] {
  const out = new Map<Hex, TxRec>();
  for (const a of attacks.values()) for (const t of a.txs) out.set(t.hash, t);
  for (const [, p] of parts) for (const t of p.log) if (!out.has(t.hash)) out.set(t.hash, { ...t, status: 'success' });
  return [...out.values()];
}

function word(_k: string, v: unknown) {
  return typeof v === 'bigint' ? v.toString(16).padStart(64, '0') : v;
}
