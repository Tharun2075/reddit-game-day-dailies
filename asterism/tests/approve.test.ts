// Approve-next-constellation confirm form: names the entry, acts only when confirmed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { approveForm, parseApprove } from '../src/shared/approve.ts';

test('form names title and author', () => {
  const f = approveForm({ day: '2026-11-21', entry: { name: 'Heron', author: 'bob' } });
  assert.match(f.form.description, /Heron/);
  assert.match(f.form.description, /u\/bob/);
  assert.equal(f.form.fields[0]!.options![0]!.value, '2026-11-21');
});

test('acts only when confirmed', () => {
  assert.equal(parseApprove({ day: ['2026-11-21'], confirm: true }), '2026-11-21');
  assert.equal(parseApprove({ day: ['2026-11-21'], confirm: false }), null);
  assert.equal(parseApprove({ day: '2026-11-21' }), null);
  assert.equal(parseApprove({ confirm: true }), null);
});
