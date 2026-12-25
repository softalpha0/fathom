// node services/guest/new-wallet.ts: creates the guest service's testnet wallet and adds GUEST_WALLET_PRIVATE_KEY to .env (never
// overwrites one). Prints the address only. The owner runs it, and copies the key into Railway (docs/GUEST_WALLET.md).
import { appendFileSync, existsSync, readFileSync } from 'node:fs';

import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';

const env = existsSync('.env') ? readFileSync('.env', 'utf8') : '';
if (/^GUEST_WALLET_PRIVATE_KEY=.+$/m.test(env))
  throw new Error('.env already has a GUEST_WALLET_PRIVATE_KEY. Not replacing it.');
const key = generatePrivateKey();
appendFileSync('.env', `${env === '' || env.endsWith('\n') ? '' : '\n'}GUEST_WALLET_PRIVATE_KEY=${key}\n`, {
  mode: 0o600,
});
console.log(`Saved to .env as GUEST_WALLET_PRIVATE_KEY. Its address: ${privateKeyToAccount(key).address}`);
