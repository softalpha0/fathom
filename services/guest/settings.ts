// The service's settings, all of them Railway variables, and what must be true before it may send anything.
import { MIN_DRAINING_SECONDS } from '../../scripts/bots/guards.ts';
import { BOT_ADDRESS } from '../../web/lib/bot-status.ts';
import { CREATOR, DEPLOYER, SERVICE_ADDRESS } from '../meme/config.ts';
import { MIN_SECRET } from './config.ts';

type Env = Record<string, string | undefined>;

export interface Settings {
  /** Off unless GUEST_ON is exactly "on". */
  on: boolean;
  dailyLimit: number;
  /** Any new value resets today's count, once. */
  reset: string;
  /** For testing which address Railway reports, before the service is turned on. */
  addressCheck: boolean;
}

export function settings(env: Env): { settings: Settings; problems: string[] } {
  const problems: string[] = [];
  const text = (env.GUEST_DAILY_LIMIT ?? '').trim();
  const dailyLimit = text === '' ? 20 : Number(text);
  if (!Number.isInteger(dailyLimit) || dailyLimit < 0 || dailyLimit > 1_000)
    problems.push('GUEST_DAILY_LIMIT must be a whole number from 0 to 1000');
  const on = (env.GUEST_ON ?? '').trim().toLowerCase();
  if (!['', 'on', 'off'].includes(on)) problems.push('GUEST_ON must be on or off');
  if ((env.GUEST_IP_SECRET ?? '').trim().length < MIN_SECRET)
    problems.push(`GUEST_IP_SECRET must be at least ${MIN_SECRET} characters of random text`);
  if (!env.RAILWAY_VOLUME_MOUNT_PATH) problems.push('no volume is attached: it holds the record of who was paid');
  if (Number(env.RAILWAY_DEPLOYMENT_DRAINING_SECONDS ?? 0) < MIN_DRAINING_SECONDS)
    problems.push(`RAILWAY_DEPLOYMENT_DRAINING_SECONDS must be ${MIN_DRAINING_SECONDS}: time to finish a transaction`);
  if (Number(env.RAILWAY_DEPLOYMENT_OVERLAP_SECONDS ?? 0) !== 0)
    problems.push('RAILWAY_DEPLOYMENT_OVERLAP_SECONDS must be 0 or not set');
  for (const name of ['DEPLOYER_PRIVATE_KEY', 'TRADER_PRIVATE_KEY', 'BOT_PRIVATE_KEY', 'MEME_BOT_PRIVATE_KEY'])
    if (env[name]) problems.push(`${name} does not belong here: remove it`);
  if (!env.PORT) problems.push('PORT is not set');
  return {
    settings: {
      on: on === 'on',
      dailyLimit,
      reset: (env.GUEST_RESET ?? '').trim(),
      addressCheck: (env.GUEST_ADDRESS_CHECK ?? '').trim().toLowerCase() === 'on',
    },
    problems,
  };
}

/** Returns what is wrong with the key's wallet, without repeating any key. `expected` is GUEST_WALLET_ADDRESS. */
export function walletProblem(address: string, expected: string | undefined): string | undefined {
  const is = (other: string) => address.toLowerCase() === other.toLowerCase();
  if (is(DEPLOYER)) return "this is the deployer's wallet. The guest service must use its own.";
  if (is(BOT_ADDRESS)) return "this is the BNB bot's wallet. The guest service must use its own.";
  if (is(SERVICE_ADDRESS)) return "this is the Four.meme service's wallet. The guest service must use its own.";
  if (is(CREATOR)) return "this is the token creator's wallet. The guest service must use its own.";
  if (!expected?.trim()) return 'GUEST_WALLET_ADDRESS is not set: it says which wallet the key must belong to';
  if (!is(expected.trim())) return 'the key does not belong to GUEST_WALLET_ADDRESS';
  return undefined;
}
