import { snapToQuestionStep } from './stats.js';
import type { Question } from './types.js';

export type PlayPhase = 'guess' | 'own';

/** One question in progress; null means the player has not moved that slider yet. */
export interface DraftAnswer {
  questionId: string;
  guess: number | null;
  own: number | null;
}

/** Saved per player per day so a reload or Back resumes where they left off. */
export interface PlayProgress {
  index: number;
  phase: PlayPhase;
  drafts: DraftAnswer[];
}

/**
 * Where an untouched slider sits: the middle of the range, never the default,
 * the earlier guess or the crowd value, so doing nothing earns no free score.
 */
export function neutralValue(q: Question): number {
  return snapToQuestionStep(q, (q.min + q.max) / 2);
}

export function initialProgress(questions: Question[]): PlayProgress {
  return {
    index: 0,
    phase: 'guess',
    drafts: questions.map((q) => ({ questionId: q.id, guess: null, own: null })),
  };
}

/** The player may lock a step only after they moved its slider. */
export function canAdvance(draft: DraftAnswer | undefined, phase: PlayPhase): boolean {
  return !!draft && draft[phase] !== null;
}

/** Answers ready to submit, or null while any slider is untouched. */
export function completedAnswers(progress: PlayProgress) {
  const out: { questionId: string; guess: number; own: number }[] = [];
  for (const d of progress.drafts) {
    if (d.guess === null || d.own === null) return null;
    out.push({ questionId: d.questionId, guess: d.guess, own: d.own });
  }
  return out;
}

const cleanValue = (q: Question, v: unknown): number | null =>
  typeof v === 'number' && Number.isFinite(v) ? snapToQuestionStep(q, v) : null;

/**
 * Trusts nothing from the client or an old save: drafts follow today's questions,
 * values are snapped into range, and the position never points past the first
 * untouched step.
 */
export function sanitizeProgress(questions: Question[], raw: unknown): PlayProgress {
  const fresh = initialProgress(questions);
  if (!raw || typeof raw !== 'object') return fresh;
  const r = raw as { index?: unknown; phase?: unknown; drafts?: unknown };
  const byId = new Map<string, { guess?: unknown; own?: unknown }>();
  if (Array.isArray(r.drafts)) {
    for (const d of r.drafts) {
      if (d && typeof d === 'object' && typeof (d as { questionId?: unknown }).questionId === 'string') {
        byId.set((d as { questionId: string }).questionId, d as { guess?: unknown; own?: unknown });
      }
    }
  }
  const drafts = questions.map((q) => {
    const d = byId.get(q.id);
    return { questionId: q.id, guess: cleanValue(q, d?.guess), own: cleanValue(q, d?.own) };
  });
  // Furthest step the drafts allow: the first slider still untouched.
  let maxIndex = 0;
  let maxPhase: PlayPhase = 'guess';
  for (let i = 0; i < drafts.length; i++) {
    const d = drafts[i]!;
    maxIndex = i;
    if (d.guess === null) { maxPhase = 'guess'; break; }
    maxPhase = 'own';
    if (d.own === null) break;
  }
  let index = typeof r.index === 'number' && Number.isInteger(r.index) ? r.index : 0;
  let phase: PlayPhase = r.phase === 'own' ? 'own' : 'guess';
  index = Math.max(0, Math.min(index, questions.length - 1));
  if (index > maxIndex || (index === maxIndex && phase === 'own' && maxPhase === 'guess')) {
    index = maxIndex;
    phase = maxPhase;
  }
  return { index, phase, drafts };
}

/** Below this many real players, the shown median also counts the 3 dev-team guesses. */
export const MIN_REAL_FOR_PURE_MEDIAN = 5;

/** Warns that the score can still swing while the crowd is small; null once it is big enough. */
export function provisionalNote(totalPlayers: number, minPlayers = MIN_REAL_FOR_PURE_MEDIAN): string | null {
  if (totalPlayers >= minPlayers) return null;
  return `Score is provisional until ${minPlayers} players answer (${totalPlayers} so far).`;
}

/** Tells a returning player their score moved as more people played; null when unchanged or unknown. */
export function scoreMovedNote(scoreAtSubmit: number | null | undefined, totalScore: number): string | null {
  if (scoreAtSubmit == null || !Number.isFinite(scoreAtSubmit) || scoreAtSubmit === totalScore) return null;
  return `Your score changed since you played as more people answered: was ${scoreAtSubmit}, now ${totalScore}.`;
}

/** Hour (UTC) the daily post is due; the scheduler retries every hour after it. */
export const DAILY_POST_UTC = '00:05 UTC';
