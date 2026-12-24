// What must be true before the service may send anything: its own wallet, and safe host settings.
import { MIN_DRAINING_SECONDS } from '../../scripts/bots/guards.ts';
import { BOT_ADDRESS } from '../../web/lib/bot-status.ts';
import { CREATOR, DEPLOYER, SERVICE_ADDRESS } from './config.ts';

/** Returns what is wrong with the key's wallet, without repeating any key. */
export function walletProblem(address: string, expected = SERVICE_ADDRESS): string | undefined {
  const is = (other: string) => address.toLowerCase() === other.toLowerCase();
  if (is(CREATOR)) return "this is the token creator's wallet: its fills are public, and it would trade with visitors";
  if (is(DEPLOYER)) return "this is the deployer's wallet. The service must use its own.";
  if (is(BOT_ADDRESS)) return "this is the BNB bot's wallet. The service must use its own.";
  if (!expected) return 'SERVICE_ADDRESS in services/meme/config.ts is empty: the service has no wallet yet';
  if (!is(expected)) return `the key belongs to ${address}, not to the service's wallet ${expected}`;
  return undefined;
}

export function railwayProblems(env: Record<string, string | undefined>): string[] {
  const out: string[] = [];
  if (!env.RAILWAY_VOLUME_MOUNT_PATH) out.push('no volume is attached: it is what keeps two copies from running');
  if (Number(env.RAILWAY_DEPLOYMENT_DRAINING_SECONDS ?? 0) < MIN_DRAINING_SECONDS)
    out.push(`RAILWAY_DEPLOYMENT_DRAINING_SECONDS must be ${MIN_DRAINING_SECONDS}: time to finish a transaction`);
  if (Number(env.RAILWAY_DEPLOYMENT_OVERLAP_SECONDS ?? 0) !== 0)
    out.push('RAILWAY_DEPLOYMENT_OVERLAP_SECONDS must be 0 or not set');
  for (const name of ['DEPLOYER_PRIVATE_KEY', 'TRADER_PRIVATE_KEY', 'BOT_PRIVATE_KEY'])
    if (env[name]) out.push(`${name} does not belong here: remove it`);
  if (!env.PORT) out.push('PORT is not set');
  return out;
}
