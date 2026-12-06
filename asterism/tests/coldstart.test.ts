import { test } from 'node:test';
import assert from 'node:assert/strict';
import { postGateKey, postOnce, runDaily, type PostGate } from '../src/shared/daily.ts';
import { chooseNextPuzzle, recentWinners, type Entry } from '../src/shared/rollover.ts';
import { HOUSE_AUTHOR, type AtlasItem } from '../src/shared/sky.ts';
import { readFileSync } from 'node:fs';

const fakeGate = (): PostGate & { keys: Set<string> } => {
  const keys = new Set<string>();
  return {
    keys,
    async claim(k) { if (keys.has(k)) return false; keys.add(k); return true; },
    async release(k) { keys.delete(k); },
  };
};

test('cold-1 post gate: a failed post frees post:<D> so the next run posts (no lost day)', async () => {
  const gate = fakeGate();
  let calls = 0;
  await assert.rejects(postOnce(gate, '2026-11-23', async () => { calls++; throw new Error('reddit 503'); }));
  assert.equal(gate.keys.has(postGateKey('2026-11-23')), false);
  const made = await postOnce(gate, '2026-11-23', async () => { calls++; return { id: 't3_x' }; });
  assert.deepEqual(made, { id: 't3_x' });
  assert.equal(await postOnce(gate, '2026-11-23', async () => ({ id: 't3_dup' })), null, 'second success is blocked');
  assert.equal(calls, 2);
});

test('cold-1 rollover throws: the daily post is still made', async () => {
  let posted = false;
  const r = await runDaily(async () => { throw new Error('redis busy'); }, async () => { posted = true; return { id: 't3_y' }; });
  assert.equal(posted, true);
  assert.deepEqual(r.post, { id: 't3_y' });
  assert.equal(r.errors.length, 1);
});

test('cold-1 scheduler retry: an hourly catch-up cron hits the same idempotent daily endpoint', () => {
  const cfg = JSON.parse(readFileSync(new URL('../devvit.json', import.meta.url), 'utf8'));
  const tasks = Object.values(cfg.scheduler.tasks) as { endpoint: string; cron: string }[];
  const daily = tasks.filter((t) => t.endpoint === '/internal/scheduler/daily');
  assert.ok(daily.some((t) => t.cron.split(' ')[1] === '*'), 'an hourly run exists');
});

const atlasWin = (day: string, author: string): AtlasItem => ({ id: `atlas_${day}`, name: `N${day}`, author, motif: 'm', dateStr: day, edges: [], stars: {}, wx: 0, wy: 0 });
const entry = (id: string, author: string, t: number): Entry => ({ id, name: id, author, motif: 'm', dateStr: '2026-11-23', edges: ['0-1', '1-2', '2-3'], submittedAt: t });

test('cold-1 same user wins again: a winner from the last 3 days steps aside when someone else drew', () => {
  const atlas = [atlasWin('2026-11-21', 'alice'), atlasWin('2026-11-19', 'bob'), atlasWin('2026-11-22', HOUSE_AUTHOR)];
  assert.deepEqual([...recentWinners('2026-11-23', atlas)], ['alice']);
  const es = [entry('e1', 'alice', 1), entry('e2', 'carol', 2)];
  assert.equal(chooseNextPuzzle('2026-11-23', es, { e1: 9, e2: 1 }, atlas).winner?.id, 'e2');
  // A lone recent winner still beats a house figure.
  assert.equal(chooseNextPuzzle('2026-11-23', [es[0]!], { e1: 0 }, atlas).winner?.id, 'e1');
  // After the window the player can win again.
  assert.equal(chooseNextPuzzle('2026-11-25', es, { e1: 9, e2: 1 }, atlas).winner?.id, 'e1');
});
