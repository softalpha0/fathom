// The service on Railway, with its own wallet, answering a visitor on the /meme page on 25 Dec 2026. Read-only:
//   node evidence/fourmeme/service-live.ts
// Reads the gas and block of each transaction and writes evidence/data/fourmeme/service-live.json. The visitor was a
// throwaway test wallet in a browser. `recorded` is what the page showed it after decrypting: only it can read that.
import type { Hex } from 'viem';

import { writeJson } from '../../scripts/demo/lib.ts';
import { publicClient } from '../../scripts/lib/chain.ts';
import { SERVICE_ADDRESS } from '../../services/meme/config.ts';

const TXS: [string, Hex][] = [
  [
    'second wallet: 5,000,000,000 FTMEME to the service',
    '0x7935e084db9f6f37d08a1b0f18b5897778348e8208e26b0450c17051a05cfcc6',
  ],
  ['deployer: 0.002 tBNB to the visitor', '0xa4456154846be586326f943b7b0eb044181a6a9ae279966351e39dcbde17b1bf'],
  ['visitor: deposit 100 cUSDCMock', '0xb361489c58c7ca7f4e5ba29b2fed0b2d37514010d806b2491958fdc85f34d5f0'],
  ['visitor: buy order', '0xa888e58f3ed59e1304195cde8c216f76f6658f0828fe86654331fe5f00f32d0d'],
  ['service: sell order', '0xe7c2a57838bc2589ecbd994a300e2e7ff6233ae14b86d9463caa9d4f5b34c0a5'],
  ['service: settle batch 325', '0xa574852c8d9f90d21b810a93873c818f511e5d30f52f2b826015f1a80bbd9a97'],
  ['visitor: sell order', '0x9db81deaac8692db21b93dad06c1b4f4674374a1e2615f8bc2b4936d168a5096'],
  ['service: buy order', '0xdea5070e4e9e6265b216e798e7fef12be6749e30e62cfd17d13d9218b958580d'],
  ['service: settle batch 326', '0xaece64535df6b3f8b7b81c66566cc4be0d947bcec60d88b77dbff3528d386c27'],
];

const txs = await Promise.all(
  TXS.map(async ([label, hash]) => {
    const r = await publicClient.getTransactionReceipt({ hash });
    if (r.status !== 'success') throw new Error(`${label}: ${r.status}`);
    return { label, hash, gasUsed: r.gasUsed.toString(), block: r.blockNumber.toString() };
  }),
);
const last = await publicClient.getBlock({ blockNumber: BigInt(txs[txs.length - 1].block) });
writeJson('evidence/data/fourmeme/service-live.json', {
  chainId: 97,
  script: 'evidence/fourmeme/service-live.ts',
  finishedAt: new Date(Number(last.timestamp) * 1000).toISOString(),
  note: 'The service ran on Railway from its own wallet. The visitor used the /meme page. All these wallets are ours.',
  service: SERVICE_ADDRESS,
  visitor: '0xa7a6Ab993E66B5452aBb98CBA87673E719A639D1',
  visits: [
    { visitor: 'buys', batch: '325', order: '15', answer: '16' },
    { visitor: 'sells', batch: '326', order: '17', answer: '18' },
  ],
  recorded: {
    note: 'Decrypted by the visitor on the page. Nobody else can check these values.',
    buyFill: '50,000,000 FTMEME for 1.13625 cUSDCMock',
    sellFill: '30,000,000 FTMEME for 0.68175 cUSDCMock',
    balanceAfter: '20,000,000 FTMEME and 99.5455 cUSDCMock',
  },
  txs,
});
console.log(`recorded ${txs.length} transactions`);
