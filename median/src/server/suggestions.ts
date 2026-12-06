import { englishDataset, englishRecommendedTransformers, RegExpMatcher } from 'obscenity';
import type { Question } from '../shared/types.js';
import type { RedisLike } from './store.js';
import { KEYS } from './store.js';

const matcher = new RegExpMatcher({ ...englishDataset.build(), ...englishRecommendedTransformers });

export const SUGGEST_HELP = 'Suggest a question: comment "SUGGEST: How many cups of tea a day? [0-10 cups]"';

const PATTERN = /^\s*suggest\s*:\s*([^\[\]]{6,140}?)\s*(?:\[\s*(-?\d+(?:\.\d+)?)\s*[-–—]\s*(-?\d+(?:\.\d+)?)\s*([^\]]{0,12})\])?\s*$/i;

export type Pending = { commentId: string; author: string; score: number; question: Question };

/** Reasons a suggestion is refused; empty string means it passed. */
export function rejectReason(text: string): string {
  if (/https?:|www\.|\.com\b|\/r\/|\bu\//i.test(text)) return 'links and mentions are not allowed';
  if (matcher.hasMatch(text)) return 'it did not pass the word filter';
  return '';
}

/** Parses `SUGGEST: prompt [min-max unit]` into a slider question. Default range 0-100. */
export function parseSuggestion(body: string, commentId: string, author: string): Question | null {
  const line = body.split('\n').find((l) => /^\s*suggest\s*:/i.test(l));
  const m = line ? PATTERN.exec(line) : null;
  if (!m || !m[1]) return null;
  const prompt = m[1].trim();
  let min = m[2] !== undefined ? Number(m[2]) : 0;
  let max = m[3] !== undefined ? Number(m[3]) : 100;
  if (min > max) [min, max] = [max, min];
  if (!(max - min >= 2) || max - min > 1_000_000) return null;
  const rawStep = (max - min) / 100;
  const step = rawStep <= 1 ? 1 : Math.pow(10, Math.ceil(Math.log10(rawStep)));
  const unitText = (m[4] ?? '').trim();
  if (rejectReason(`${prompt} ${unitText}`)) return null;
  const mid = min + Math.round((max - min) / 2 / step) * step;
  return {
    id: `c_${commentId.replace(/^t1_/, '')}`,
    prompt,
    min,
    max,
    step,
    unit: unitText ? ` ${unitText}` : '',
    lowLabel: 'Less',
    highLabel: 'More',
    defaultValue: mid,
    source: 'community',
    suggestedBy: author,
  };
}

/** Keeps the top-voted valid suggestions as pending, waiting for a mod. */
export async function storePending(
  r: RedisLike,
  comments: { id: string; body: string; score: number; authorName: string }[],
  limit = 10
): Promise<Pending[]> {
  const found: Pending[] = [];
  for (const c of comments) {
    if (c.score < 1 || c.authorName === '[deleted]') continue;
    const q = parseSuggestion(c.body, c.id, c.authorName);
    if (q) found.push({ commentId: c.id, author: c.authorName, score: c.score, question: q });
  }
  found.sort((a, b) => b.score - a.score);
  const top = found.slice(0, limit);
  // Pending holds only the latest pick: older days' leftovers are cleared first.
  const old = await r.hGetAll(KEYS.pending);
  if (Object.keys(old).length) await r.hDel(KEYS.pending, Object.keys(old));
  if (top.length) {
    await r.hSet(KEYS.pending, Object.fromEntries(top.map((p) => [p.commentId, JSON.stringify(p)])));
  }
  return top;
}

/** Mod action: moves a suggestion into the approved queue used by the next schedule. */
export async function approveSuggestion(
  r: RedisLike,
  comment: { id: string; body: string; score: number; authorName: string }
): Promise<{ ok: true; question: Question } | { ok: false; reason: string }> {
  const filtered = rejectReason(comment.body);
  if (filtered) return { ok: false, reason: `Not approved: ${filtered}.` };
  const q = parseSuggestion(comment.body, comment.id, comment.authorName);
  if (!q) return { ok: false, reason: `Not a valid suggestion. ${SUGGEST_HELP}` };
  if ((await r.hSetNX(`${KEYS.approved}:used`, comment.id, '1')) !== 1) {
    return { ok: false, reason: 'Already approved before.' };
  }
  await r.zAdd(KEYS.approved, { member: JSON.stringify(q), score: comment.score });
  await r.hDel(KEYS.pending, [comment.id]);
  return { ok: true, question: q };
}
