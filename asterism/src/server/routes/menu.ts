import { Hono } from 'hono';
import type { UiResponse } from '@devvit/web/shared';
import { context } from '@devvit/web/server';
import { approveForm, parseApprove } from '../../shared/approve.ts';
import { addUtcDays } from '../../shared/sky.ts';
import { approvePending, createDailyPost, ensureDay, getPuzzle, listEntries, pendingReviews, removeEntry, todayUtc } from '../core/store.ts';

export const menu = new Hono();

const postUrl = (id: string) => `https://reddit.com/r/${context.subredditName}/comments/${id.replace(/^t3_/, '')}`;

menu.post('/post-create', async (c) => {
  try {
    const today = todayUtc();
    await ensureDay(today);
    const post = await createDailyPost(today, true);
    return c.json<UiResponse>({ navigateTo: postUrl(post!.id) });
  } catch (error) {
    console.error(`Error creating post: ${error}`);
    return c.json<UiResponse>({ showToast: 'Failed to create post' }, 400);
  }
});

// Mod tool: pick one of tonight's constellations, or tonight's promoted puzzle, and remove it (with its votes).
menu.post('/remove-entry', async (c) => {
  const today = todayUtc();
  const yesterday = addUtcDays(today, -1);
  const promotedId = (await getPuzzle(today))?.entryId;
  const won = promotedId ? (await listEntries(yesterday)).filter((e) => e.id === promotedId) : [];
  const options = [
    ...won.map((e) => ({ label: `Tonight's puzzle: ${e.name} — u/${e.author}`, value: `${yesterday}|${e.id}` })),
    ...(await listEntries(today)).map((e) => ({ label: `${e.name} — u/${e.author}`, value: `${today}|${e.id}` })),
  ];
  if (options.length === 0) return c.json<UiResponse>({ showToast: 'No constellations tonight' });
  return c.json<UiResponse>({
    showForm: {
      name: 'removeEntry',
      form: {
        title: 'Remove a constellation',
        acceptLabel: 'Remove',
        fields: [{
          name: 'entryId', label: 'Constellation', type: 'select', required: true,
          options,
        }],
      },
    },
  });
});

export const forms = new Hono();

forms.post('/remove-entry', async (c) => {
  const body = await c.req.json<{ entryId?: string | string[] }>();
  const raw = Array.isArray(body.entryId) ? body.entryId[0] : body.entryId;
  const [day, id] = (raw ?? '').split('|');
  const ok = day && id ? await removeEntry(day, id) : false;
  const held = ok && (await pendingReviews(todayUtc())).some((r) => r.day === day);
  return c.json<UiResponse>({ showToast: !ok ? 'Not found' : held ? 'Removed. Next pick is waiting: use "approve next constellation"' : 'Constellation removed' });
});

// Mod tool: after a removed winner, promote the next-ranked constellation (never done automatically). Asks first.
menu.post('/approve-review', async (c) => {
  const [first] = await pendingReviews(todayUtc());
  if (!first) return c.json<UiResponse>({ showToast: 'Nothing is waiting for review' });
  return c.json<UiResponse>({ showForm: approveForm(first) });
});

forms.post('/approve-review', async (c) => {
  const day = parseApprove(await c.req.json<{ day?: string | string[]; confirm?: boolean }>());
  if (!day) return c.json<UiResponse>({ showToast: 'Not approved' });
  const p = await approvePending(day);
  return c.json<UiResponse>({ showToast: p ? `Promoted ${p.name} by u/${p.author}` : 'That entry is gone' });
});
