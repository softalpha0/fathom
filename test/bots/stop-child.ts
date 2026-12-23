// Run by bots.ts: a stand-in for the bot's loop, with a slow "transaction", to be stopped with a real SIGTERM.
// `pnpm test` loads every file under test/, this one too: it must do nothing there, because its loop never ends by itself.
import { lifecycle, Stopping } from '../../scripts/bots/lifecycle.ts';

if (process.argv[2] === 'run') {
  const life = lifecycle();
  const send = life.guard(async (n: number) => {
    console.log(`sent ${n}`);
    await new Promise((r) => setTimeout(r, 1_000));
    console.log(`confirmed ${n}`);
  });
  for (let n = 1; !life.stopping(); n++) {
    try {
      await send(n);
      await send(n + 100); // as in a deposit: a second transaction right after the first
    } catch (e) {
      if (!(e instanceof Stopping)) throw e;
      console.log('refused');
    }
    await life.sleep(60_000);
  }
  console.log('left the loop');
  process.exit(0);
}
