// Adds a second testnet wallet (TRADER_PRIVATE_KEY) to .env for the 1-vs-1 run. Prints the address only.
import { appendFileSync, existsSync } from 'node:fs';

import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';

if (existsSync('.env')) process.loadEnvFile('.env');
const existing = (process.env.TRADER_PRIVATE_KEY ?? '').trim();
if (existing) {
  console.log(`TRADER_PRIVATE_KEY already set: ${privateKeyToAccount(`0x${existing.replace(/^0x/i, '')}`).address}`);
} else {
  const key = generatePrivateKey();
  appendFileSync('.env', `\nTRADER_PRIVATE_KEY=${key}\n`);
  console.log(`Added TRADER_PRIVATE_KEY to .env for ${privateKeyToAccount(key).address} (testnet only)`);
}
