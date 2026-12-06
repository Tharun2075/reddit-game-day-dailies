import { Hono } from 'hono';
import { context, reddit, settings } from '@devvit/web/server';
import { addUtcDays, HOUSE_AUTHOR } from '../../shared/sky.ts';
import { runRollover } from '../../shared/rollover.ts';
import { runDaily } from '../../shared/daily.ts';
import { createDailyPost, ensureDay, rolloverStore, todayUtc } from '../core/store.ts';

export const scheduler = new Hono();

// Cron 00:00 UTC: promote yesterday's top-voted constellation (SETNX-gated), then make today's post.
scheduler.post('/daily', async (c) => {
  const today = todayUtc();
  // The post is made even when the rollover throws (ensureDay builds the puzzle lazily); a failed post frees its gate.
  const { rolled, post, errors } = await runDaily(
    () => runRollover(rolloverStore, addUtcDays(today, -1)),
    async () => {
      await ensureDay(today);
      return createDailyPost(today);
    },
  );
  if (rolled && rolled.puzzle.author !== HOUSE_AUTHOR) await cartographerFlair(rolled.puzzle.author);
  console.log('daily', today, rolled ? `promoted ${rolled.puzzle.name}` : 'already promoted', post ? `post ${post.id}` : 'post exists');
  if (errors.length) {
    console.error('daily errors (the hourly catch-up run retries)', errors);
    return c.json({ status: 'error', message: errors.join('; ') }, 500);
  }
  return c.json({ status: 'ok' });
});

/** Mods can turn on a "Cartographer" user flair for the player whose drawing won (subreddit setting, off by default). */
async function cartographerFlair(username: string): Promise<void> {
  try {
    if (!(await settings.get<boolean>('creatorFlair'))) return;
    await reddit.setUserFlair({ subredditName: context.subredditName, username, text: '✦ Cartographer' });
  } catch (e) {
    console.error('creator flair', e);
  }
}
