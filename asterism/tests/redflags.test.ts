// T15: 200 red-flag names are all refused by checkName. Abuse cases are derived from the filter's own
// encoded lists (no plain list in this file); contact/personal-data cases are written out. No outside calls.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkName, RED_FLAG_LISTS } from '../src/shared/rules.ts';

const LEET: Record<string, string> = { a: '4', e: '3', i: '1', o: '0', s: '5', t: '7' };
const leet = (w: string) => w.replace(/[aeiost]/g, (c) => LEET[c]!);
const stretch = (w: string) => w[0]! + w[1]!.repeat(4) + w.slice(2);
const cap = (w: string) => w[0]!.toUpperCase() + w.slice(1);

const PERSONAL = [
  'visit example.com', 'mysite dot net', 'shop (dot) io', 'free stuff . gg', 'best deals.xyz', 'my blog.org now',
  'www star', 'https stars', 'go to stars.app', 'my link.ly', 'a@b', 'me at gmail.com', 'star at yahoo dot com',
  'call 555 123 4567', '5551234567', '555-123-4567', '+44 20 7946 0958', 'card 4111 1111 1111', 'id 123 45 6789',
  '12 Baker Street', '742 Evergreen Terrace St', '1600 Penn Ave', 'dm me', 'Call Me Maybe Tonight', 'text me pls',
  'my number is here', 'add me on snapchat', 'find my insta', 'whatsapp group', 'my ssn star',
];
const PHRASES = RED_FLAG_LISTS.phrases.map((p) => cap(p));
const WORD_VARIANTS = RED_FLAG_LISTS.words.flatMap((w) => [
  `Big ${cap(w)} Star`,
  `The ${leet(w)}`,
  w.split('').join(' '),
  `${stretch(w)} sky`,
]);
const STEM_VARIANTS = RED_FLAG_LISTS.stems.map((w) => `Mega${w}y`);
const RED_FLAGS = [...PERSONAL, ...PHRASES, ...STEM_VARIANTS, ...WORD_VARIANTS].slice(0, 200);

test('T15 red flags: 200 lines (abuse, leetspeak, spacing, links, contacts, personal data) are 100% refused', () => {
  assert.equal(RED_FLAGS.length, 200);
  const passed = RED_FLAGS.filter((n) => checkName(n) === null);
  assert.deepEqual(passed, [], `${passed.length}/200 slipped through`);
});

test('T15 red flags: clean names stay allowed (no Scunthorpe problem)', () => {
  const clean = ['Peacock', 'Dickens Star', 'Scunthorpe Lights', 'Spica Crown', 'Cockpit Lamp', 'Grasshopper', 'Classic Bass',
    'Niger River', 'Raccoon', 'Route 66', 'The 1999 Comet', 'Shiitake Cap', 'Therapist Owl', 'Sussex Kite', 'Bobs Lantern'];
  assert.deepEqual(clean.filter((n) => checkName(n) !== null), []);
});
