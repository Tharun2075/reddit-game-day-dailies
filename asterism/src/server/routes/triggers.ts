import { Hono } from 'hono';
import type { TriggerResponse } from '@devvit/web/shared';
import { createDailyPost, ensureDay, todayUtc } from '../core/store.ts';

export const triggers = new Hono();

// Install: seed the 21 constellations + day-one puzzle, then make today's post.
triggers.post('/on-app-install', async (c) => {
  try {
    const today = todayUtc();
    await ensureDay(today);
    const post = await createDailyPost(today);
    return c.json<TriggerResponse>({ status: 'success', message: `seeded; post ${post?.id ?? 'exists'}` });
  } catch (error) {
    console.error(`install failed: ${error}`);
    return c.json<TriggerResponse>({ status: 'error', message: 'install failed' }, 400);
  }
});
