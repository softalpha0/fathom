// Creates a throwaway testnet wallet and writes its key to .env. Prints the address only.
import { existsSync, writeFileSync } from 'node:fs';

import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';

if (existsSync('.env')) throw new Error('.env already exists. Not overwriting it.');
const key = generatePrivateKey();
writeFileSync(
  '.env',
  `BSC_TESTNET_RPC_URL=https://data-seed-prebsc-1-s1.bnbchain.org:8545\nDEPLOYER_PRIVATE_KEY=${key}\n`,
  {
    mode: 0o600,
  },
);
console.log(`Testnet wallet saved to .env. Fund this address with tBNB: ${privateKeyToAccount(key).address}`);
