import { test } from 'node:test';
import assert from 'node:assert/strict';
import { atlasDayLabel, prettyDate } from '../src/shared/sky.ts';

test('prettyDate renders a UTC day key as that day in any TZ', () => {
  assert.equal(prettyDate('2026-11-23'), 'Nov 23');
  assert.equal(prettyDate('2026-01-01'), 'Jan 1');
  assert.equal(prettyDate('2026-12-31'), 'Dec 31');
});

test('atlas card shows the puzzle day: atlas_<D> is played on D+1', () => {
  assert.equal(atlasDayLabel({ id: 'atlas_2026-11-22', dateStr: '2026-11-22' }), 'Nov 23');
  assert.equal(atlasDayLabel({ id: 'atlas_2026-12-31', dateStr: '2026-12-31' }), 'Jan 1');
  assert.equal(atlasDayLabel({ id: 'atlas_seed_3', dateStr: '2026-11-10' }), 'Nov 10');
});
