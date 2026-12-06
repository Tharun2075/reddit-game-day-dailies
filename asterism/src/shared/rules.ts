// Pure game rules: scoring, hints, the name filter, winner choice, streaks and the share line.
import { addUtcDays, parseEdge, prettyDate } from './sky.ts';
import { HINT_MAX, knownCorrect, pickHintEdge, pickHintStar } from './hints.ts';

export const MAX_TRIES = 3;
export const MIN_LINES = 3;
export const MAX_LINES = 12;

export type Attempt = { matched: number; extraWrong: number; total: number; exact: boolean };

/** Exact edge overlap: every target line found and no extra line. */
export function scoreAttempt(player: string[], target: string[]): Attempt {
  const t = new Set(target);
  const p = new Set(player);
  let matched = 0;
  for (const k of p) if (t.has(k)) matched++;
  const extraWrong = p.size - matched;
  return { matched, extraWrong, total: t.size, exact: matched === t.size && extraWrong === 0 };
}

/** Hint after try 1: the first star of the first target line the player is missing. */
export function firstMissingStar(player: string[], target: string[]): number | null {
  const p = new Set(player);
  const missing = target.find((k) => !p.has(k));
  return missing === undefined ? null : parseEdge(missing)[0];
}

export type SolveState = {
  edgesTried: string[][];
  status: 'playing' | 'won' | 'lost';
  bestScore: number;
  hintStarId: number | null;
  /** Legacy (before 2026-11-23): line count left after the 2nd miss. No longer set. */
  hintRemaining: number | null;
  /** Hint ladder step reached (0-3); missing on rounds saved before 2026-11-23. */
  hintLevel?: number;
  /** H2: one correct line, chosen once when step 2 is reached. */
  hintEdge?: string | null;
};

/** Hint step of a saved round, also for rounds saved before the ladder existed. */
export function hintLevelOf(s: SolveState): number {
  if (typeof s.hintLevel === 'number') return s.hintLevel;
  return s.hintRemaining !== null && s.hintRemaining !== undefined ? 2 : s.hintStarId !== null ? 1 : 0;
}

/** Move the hint ladder up to `level` (never down). Each step's star/line is picked once, then kept. */
export function advanceHint(state: SolveState, target: string[], level: number): SolveState {
  const to = Math.min(HINT_MAX, Math.max(hintLevelOf(state), level));
  const next: SolveState = { ...state, hintLevel: to };
  const known = knownCorrect(state.edgesTried, target);
  if (to >= 1 && next.hintStarId === null) next.hintStarId = pickHintStar(known, target);
  if (to >= 2 && !next.hintEdge) next.hintEdge = pickHintEdge(known, target, next.hintStarId);
  return next;
}

export function newSolveState(): SolveState {
  return { edgesTried: [], status: 'playing', bestScore: 0, hintStarId: null, hintRemaining: null };
}

/** Apply one try (server side). Returns the new state and the attempt score. */
export function applyTry(state: SolveState, player: string[], target: string[]): { state: SolveState; attempt: Attempt } {
  if (state.status !== 'playing') throw new Error('puzzle already finished');
  const attempt = scoreAttempt(player, target);
  const tries = state.edgesTried.length + 1;
  let next: SolveState = { ...state, edgesTried: [...state.edgesTried, player.slice()] };
  next.bestScore = Math.max(state.bestScore, attempt.matched);
  if (attempt.exact) next.status = 'won';
  else if (tries >= MAX_TRIES) next.status = 'lost';
  // A miss unlocks the next hint step by itself (miss 1 -> H1, miss 2 -> H2); H3 only on request.
  else next = advanceHint(next, target, Math.min(tries, 2));
  return { state: next, attempt };
}

// Word lists are ROT13 so the shipped bundle carries no plain slurs. Decoded once at load.
const rot13 = (s: string): string => s.replace(/[a-z]/g, (c) => String.fromCharCode(((c.charCodeAt(0) - 97 + 13) % 26) + 97));
const decode = (list: string): string[] => list.split(',').map(rot13);
/** Matched as whole words (plus s/es/ed/er/ing), so "Peacock", "Spica" or "Dickens Star" stay allowed. */
const RUDE_WORDS = decode(
  'shpx,fuvg,ovgpu,nffubyr,onfgneq,qvpx,phag,cvff,fyhg,juber,snt,snttbg,avttre,avttn,ergneq,pbpx,chffl,gjng,anmv,' +
  'xvxr,fcvp,puvax,genaal,qlxr,jnax,jnaxre,encr,encvfg,uvgyre,urvy,xlf,pbba,tbbx,jrgonpx,ornare,fxnax,obyybpx,' +
  'obyybpxf,cevpx,qbhpur,wvmm,phz,qvyqb,cravf,intvan,cbea,nany,ahqr,ahqrf,frk,vapry,vqvbg,zbeba,sngnff',
);
/** Matched anywhere inside a word ("bullshit", "motherfucker"); only stems with no common innocent host word. */
const RUDE_STEMS = decode('shpx,fuvg,ovgpu,avtt,juber,snttbg,qvyqb,cbea,wvmm,nffubyr,qvpxurnq,pbpxfhpx,zbgures,chffvrf');
/** Harassment phrases, matched on the cleaned text. */
const RUDE_PHRASES = decode(
  'xvyy lbhefrys,xvyy hefrys,xvyy lbhe frys,tb qvr,arpx lbhefrys,unat lbhefrys,qvr va n sver,v ungr lbh,lbh fhpx,' +
  'h fhpx,raq lbhefrys,hanyvir lbhefrys,fvrt urvy,juvgr cbjre,tnf gur',
);
const LEET: Record<string, string> = { '0': 'o', '3': 'e', '4': 'a', '5': 's', '7': 't', '8': 'b', '9': 'g', '@': 'a', '$': 's', '!': 'i', '|': 'l', '+': 't' };

/** Lowercase, undo leetspeak, drop punctuation, join spaced-out letters ("s h i t"). One string per reading of "1" (i or l). */
function readings(text: string): string[] {
  const out: string[] = [];
  for (const one of ['i', 'l']) {
    const leet = text.toLowerCase().replace(/[0-9@$!|+]/g, (c) => (c === '1' ? one : LEET[c] ?? c));
    const cleaned = leet.replace(/[^a-z\s]/g, '').replace(/\s+/g, ' ').trim();
    const joined = cleaned.replace(/\b(?:[a-z] )+[a-z]\b/g, (m) => m.replace(/ /g, ''));
    // Stretched letters ("fuuuuck", "niggggger"): runs of 3+ read as one and as two letters.
    out.push(joined, joined.replace(/([a-z])\1{2,}/g, '$1'), joined.replace(/([a-z])\1{2,}/g, '$1$1'));
  }
  return out;
}

export function containsRudeWord(text: string): boolean {
  return readings(text).some(
    (t) =>
      RUDE_WORDS.some((w) => new RegExp(`\\b${w}(?:s|es|ed|er|ing)?\\b`).test(t)) ||
      RUDE_STEMS.some((w) => t.includes(w)) ||
      RUDE_PHRASES.some((p) => t.includes(p)),
  );
}

const CONTACT_WORDS = /\b(?:dm me|call me|text me|add me|snap me|kik me|my (?:number|phone|address|email|insta|snap)|ssn|social security|password|snapchat|instagram|insta|whatsapp|telegram|onlyfans|cashapp|venmo|paypal|discord)\b/;
const DOMAIN = /\b[a-z0-9-]+\s*(?:\.|\(dot\)|\[dot\]| dot )\s*(?:com|net|org|io|gg|co|xyz|ly|me|tv|app|dev|ru|uk|in|info|biz|site|link|us|ca|de|fr)\b/;
const STREET = /\b\d{1,5}(?: +[a-z]+){1,3} +(?:street|st|avenue|ave|road|rd|lane|ln|blvd|drive|dr|way|court|ct)\b/;

/** Links, emails, phone numbers and other personal details never belong in a public constellation name. */
export function containsPersonalData(text: string): boolean {
  const t = text.toLowerCase();
  if (/https?|www|:\/\/|@/.test(t)) return true;
  if ((t.match(/\d/g) ?? []).length >= 7) return true; // phone, card, id numbers
  return DOMAIN.test(t) || STREET.test(t) || CONTACT_WORDS.test(t);
}

/** Returns an error message, or null when the name is fine. */
export function checkName(raw: string): string | null {
  const name = raw.trim().replace(/\s+/g, ' ');
  if (name.length < 2) return 'Give your constellation a name (2+ letters).';
  if (name.length > 30) return 'Keep the name to 30 characters.';
  if (!/^[\p{L}\p{N} '\-.,!&]+$/u.test(name)) return 'Use letters, numbers and simple punctuation only.';
  if (containsPersonalData(name)) return 'Keep links, contacts and personal details out of the name.';
  if (containsRudeWord(name)) return 'Please pick a kinder name.';
  return null;
}

export function checkLines(edges: string[]): string | null {
  const uniq = new Set(edges);
  if (uniq.size !== edges.length) return 'Duplicate lines.';
  if (uniq.size < MIN_LINES) return `Draw at least ${MIN_LINES} lines.`;
  if (uniq.size > MAX_LINES) return `Keep it to ${MAX_LINES} lines or fewer.`;
  for (const k of uniq) {
    const [a, b] = parseEdge(k);
    if (!Number.isInteger(a) || !Number.isInteger(b) || a < 0 || b < 0 || a >= b || a >= 40 || b >= 40) return 'Bad line.';
  }
  return null;
}

export type Candidate = { id: string; votes: number; submittedAt: number };

/** Most votes wins; a tie goes to the earlier submit, then the smaller id. */
export function pickWinner<T extends Candidate>(entries: T[]): T | null {
  let best: T | null = null;
  for (const e of entries) {
    if (
      !best ||
      e.votes > best.votes ||
      (e.votes === best.votes && (e.submittedAt < best.submittedAt || (e.submittedAt === best.submittedAt && e.id < best.id)))
    ) best = e;
  }
  return best;
}

/** Streak grows when the last play was yesterday; same-day plays keep it; otherwise it restarts at 1. */
export function updateStreak(prev: { streak: number; lastPlayed: string | null }, today: string): { streak: number; lastPlayed: string } {
  if (prev.lastPlayed === today) return { streak: Math.max(1, prev.streak), lastPlayed: today };
  if (prev.lastPlayed && addUtcDays(prev.lastPlayed, 1) === today) return { streak: prev.streak + 1, lastPlayed: today };
  return { streak: 1, lastPlayed: today };
}

export function shareText(puzzleDate: string, score: number, total: number, tries: number, won: boolean, streak: number): string {
  const stars = '⭐'.repeat(score) + '☆'.repeat(Math.max(0, total - score));
  return `Asterism ${prettyDate(puzzleDate)} ${stars} ${won ? tries : 'X'}/${MAX_TRIES} 🔥${streak}`;
}

/** The decoded red-flag lists, for the T15 test only (tests/redflags.test.ts builds its variants from these). */
export const RED_FLAG_LISTS = { words: RUDE_WORDS, stems: RUDE_STEMS, phrases: RUDE_PHRASES } as const;
