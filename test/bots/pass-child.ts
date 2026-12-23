// Run by bots.ts: a stand-in for a GitHub run of the bot, with the real checks and stand-in transactions. In a process
// of its own, because a pass that takes too long must end the process. `pnpm test` loads every file under
// test/, this one too: it must do nothing there, because its exit would end the whole test run.
import { alwaysOnBot } from '../../scripts/bots/guards.ts';
import { lifecycle } from '../../scripts/bots/lifecycle.ts';
import { passLimit } from '../../scripts/bots/pass-limit.ts';

const [, , url, confirmMs, sendMs, passMs] = process.argv;
if (process.argv.length > 5) {
  const say = (what: string) => {
    console.log(`${Date.now()} ${what}`);
  };
  const limit = passLimit(
    () => {
      say('expired');
      process.exit(1);
    },
    Number(sendMs),
    Number(passMs),
  );
  const life = lifecycle();
  const send = life.guard(async () => {
    say('sent');
    await new Promise((r) => setTimeout(r, Number(confirmMs)));
    say('confirmed');
  }, limit.maySend);

  await alwaysOnBot(url); // the first request of a process is slow, which matters at this scale
  for (;;) {
    const askedAt = Date.now();
    if ((await alwaysOnBot(url)).state !== 'stopped') break;
    limit.start(askedAt);
    try {
      for (let n = 0; n < 4; n++) await send();
    } catch {
      say('refused');
    }
    await life.sleep(50);
  }
  say('left');
  process.exit(0);
}
