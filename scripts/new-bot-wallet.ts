// pnpm wallet:bot: creates the demo bot's testnet wallet and adds BOT_PRIVATE_KEY to .env (never overwrites one).
// Prints the address only. The key stays in .env; copy it into the GitHub secret yourself (see docs/BOTS.md).
import { appendFileSync, existsSync, readFileSync } from 'node:fs';

import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';

const env = existsSync('.env') ? readFileSync('.env', 'utf8') : '';
if (/^BOT_PRIVATE_KEY=.+$/m.test(env)) throw new Error('.env already has a BOT_PRIVATE_KEY. Not replacing it.');
const key = generatePrivateKey();
appendFileSync('.env', `${env === '' || env.endsWith('\n') ? '' : '\n'}BOT_PRIVATE_KEY=${key}\n`, { mode: 0o600 });
console.log(
  `Bot wallet saved to .env as BOT_PRIVATE_KEY. Its address (fund it with tBNB): ${privateKeyToAccount(key).address}`,
);
