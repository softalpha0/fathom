'use client';

// Whether the demo bot is running, so a visitor knows if someone will take the other side of their order.
import { useEffect, useState } from 'react';

import { addressUrl, REPO_URL } from '@/lib/config';
import { type BotState, POLL_MS, readBot } from '@/lib/bot';
import { BOT_ADDRESS } from '@/lib/bot-status';
import { utc } from '@/lib/readable';

const TEXT = {
  online: 'It answers an order with one small order on the other side (0.1 cWBNBMock), and settles closed batches.',
  starting:
    'It is starting up. It first makes sure that no other copy is running, which can take a few minutes or longer.',
  'out-of-gas': 'It is running but its wallet is out of tBNB, so it cannot trade.',
  offline:
    'Your order fills only if another trader joins the batch. If nobody does, your funds come back when the batch settles, and you can press "Settle batch" yourself.',
  unknown: 'We could not check. Your order may not find anyone on the other side.',
} as const;
const LABEL = {
  online: 'online',
  starting: 'starting',
  'out-of-gas': 'out of gas',
  offline: 'offline',
  unknown: 'status unknown',
} as const;

export function useBot() {
  const [bot, setBot] = useState<BotState>();
  useEffect(() => {
    let live = true;
    const load = () =>
      void readBot().then((b) => {
        if (live) setBot(b);
      });
    load();
    const poll = setInterval(load, POLL_MS);
    return () => {
      live = false;
      clearInterval(poll);
    };
  }, []);

  return bot;
}

const Badge = ({ bot, name = '' }: { bot?: BotState; name?: string }) => (
  <span className={`tag ${bot?.state === 'online' ? 'live' : bot ? 'sim' : ''}`}>
    {name}
    {bot ? LABEL[bot.state] : 'checking…'}
  </span>
);
export const BotTag = ({ bot }: { bot?: BotState }) => <Badge bot={bot} name="Demo bot " />;

export function BotStatus({ bot }: { bot?: BotState }) {
  return (
    <section aria-live="polite">
      <h3 className="label">Demo bot</h3>
      <p>
        <Badge bot={bot} />
      </p>
      {bot && (
        <p className="small">
          {TEXT[bot.state]}{' '}
          <span className="muted">
            {bot.state === 'online' && `Running since ${utc(bot.since)}.`}
            {bot.state === 'offline' && bot.lastSeen && `Last seen ${utc(bot.lastSeen)}.`}
          </span>
        </p>
      )}
      <p className="small muted">
        The bot is an ordinary trader with <a href={addressUrl(BOT_ADDRESS)}>its own wallet</a> and no special rights:
        it cannot read your size or limit. <a href={`${REPO_URL}/blob/main/docs/BOTS.md`}>How it works</a>.
      </p>
    </section>
  );
}
