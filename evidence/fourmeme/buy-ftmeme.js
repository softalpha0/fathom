// Evidence: the two-wallet script that graduated our test token, launched with OpenFour's official developer toolkit,
// on our own testnet fork. It ran inside the toolkit's developer/fork-deploy folder, which holds the files it reads.
// The keys came from that folder's git-ignored .env and are not in this repo. The transactions it sent are in
// evidence/data/fourmeme/launch.json. The code below is unchanged apart from formatting.
//
// After create-ftmeme.js (SKIP_BUY=1): the creator buys about 10% of the sale, then a second test wallet buys the
// rest, which sells out the curve and graduates the token. Testnet only. Never prints a key.
// Safe to run again: each step is skipped if it is already done.
const fs = require('fs');
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '.env'), quiet: true });
const { ethers } = require('ethers');

const CREATOR_SHARE = 10n; // percent of the sale
const e = ethers.formatEther;
const read = (f) => JSON.parse(fs.readFileSync(path.join(__dirname, 'out', f), 'utf8'));

async function main() {
  const provider = new ethers.JsonRpcProvider(process.env.RPC_URL, undefined, { cacheTimeout: -1 });
  if ((await provider.getNetwork()).chainId !== 97n) throw new Error('BSC testnet only');
  if (!process.env.BUYER_PRIVATE_KEY) throw new Error('BUYER_PRIVATE_KEY is not set');
  const creator = new ethers.Wallet(process.env.DEPLOYER_PRIVATE_KEY, provider);
  const buyer = new ethers.Wallet(process.env.BUYER_PRIVATE_KEY, provider);
  if (creator.address === buyer.address) throw new Error('the two wallets must differ');
  const gas = { gasPrice: 100_000_000n };
  const fork = read('fork-deployment.json');
  const made = read('create-test-preset-result.json').results[0];
  const src = fs.readFileSync(path.join(__dirname, 'create-test-preset.js'), 'utf8');
  const tokensAbi = src.match(/"(function tokens\(.*)",\r?\n/)[1];
  const core = new ethers.Contract(
    fork.addresses.core,
    [
      tokensAbi,
      'function buy(address,uint256,uint256,uint256,bytes) payable',
      'function buyByBudget(address,uint256,uint256,uint256,bytes) payable',
    ],
    provider,
  );
  const est =
    '(uint256 curveQuote,uint256 totalFee,uint256 userPays,uint256 userReceives,uint256 tokenAmount,uint256 executionPrice)';
  const tools = new ethers.Contract(
    fork.addresses.tools,
    [`function estimateBuy(address,address,uint256,uint256,bytes) returns (tuple${est})`],
    provider,
  );
  const info = await core.tokens(made.token);
  if (!info.exists || info.creator !== creator.address) throw new Error('unexpected token or creator');
  const erc = [
    'function balanceOf(address) view returns (uint256)',
    'function allowance(address,address) view returns (uint256)',
    'function approve(address,uint256) returns (bool)',
    'function deposit() payable',
  ];
  const token = new ethers.Contract(made.token, erc, provider);
  const wbnb = new ethers.Contract(made.quote, erc, provider);
  const vault = new ethers.Contract(
    info.vault,
    [
      'function phase() view returns (uint8)',
      'function isSoldOut() view returns (bool)',
      'function remainingForSale() view returns (uint256)',
    ],
    provider,
  );
  const out = { token: made.token, creator: creator.address, buyer: buyer.address };

  const sent = async (label, tx) => {
    const r = await (await tx).wait();
    if (r.status !== 1) throw new Error(`${label} failed`);
    console.log(label, r.hash, 'gas', r.gasUsed.toString());
    return r.hash;
  };
  // Wraps what is missing and lets Core take exactly `amount`.
  const ready = async (wallet, amount) => {
    const has = await wbnb.balanceOf(wallet.address);
    if (has < amount) await sent('  wrap', wbnb.connect(wallet).deposit({ ...gas, value: amount - has }));
    if ((await wbnb.allowance(wallet.address, fork.addresses.core)) < amount) {
      await sent('  approve', wbnb.connect(wallet).approve(fork.addresses.core, amount, gas));
    }
  };

  const target = (info.saleAmount * CREATOR_SHARE) / 100n;
  if ((await token.balanceOf(creator.address)) === 0n) {
    const q = await tools.estimateBuy.staticCall(made.token, creator.address, target, 0n, '0x');
    const max = (q.userPays * 102n) / 100n;
    console.log('creator buys', e(target), 'for about', e(q.userPays), 'WBNB');
    await ready(creator, max);
    out.creatorBuyTx = await sent('creator buy', core.connect(creator).buy(made.token, target, max, 0n, '0x', gas));
  }
  if (!(await vault.isSoldOut())) {
    const left = await vault.remainingForSale();
    const q = await tools.estimateBuy.staticCall(made.token, buyer.address, left, 0n, '0x');
    const max = (q.userPays * 102n) / 100n;
    const need = max + 2_000_000_000_000_000n; // plus 0.002 for gas
    const has = await provider.getBalance(buyer.address);
    const wrapped = await wbnb.balanceOf(buyer.address);
    console.log('second wallet buys', e(left), 'for about', e(q.userPays), 'WBNB');
    if (has + wrapped < need) {
      const send = need - has - wrapped;
      const bal = await provider.getBalance(creator.address);
      if (bal < send + 1_000_000_000_000_000n) throw new Error(`not enough tBNB: have ${e(bal)}, need ${e(send)}`);
      out.fundTx = await sent(
        'fund second wallet',
        creator.sendTransaction({ to: buyer.address, value: send, ...gas }),
      );
    }
    await ready(buyer, max);
    out.sellOutTx = await sent(
      'second wallet buy',
      core.connect(buyer).buyByBudget(made.token, max, 0n, 0n, '0x', gas),
    );
  }
  out.phase = Number(await vault.phase());
  out.soldOut = await vault.isSoldOut();
  for (const [n, w] of [
    ['creator', creator],
    ['buyer', buyer],
  ]) {
    out[`${n}Tokens`] = e(await token.balanceOf(w.address));
    out[`${n}Tbnb`] = e(await provider.getBalance(w.address));
    out[`${n}Wbnb`] = e(await wbnb.balanceOf(w.address));
  }
  console.log(JSON.stringify(out, null, 2));
  fs.writeFileSync(path.join(__dirname, 'out', `launch-${Date.now()}.json`), JSON.stringify(out, null, 2));
}
main().catch((x) => {
  console.error(x.shortMessage || x.message);
  process.exit(1);
});
