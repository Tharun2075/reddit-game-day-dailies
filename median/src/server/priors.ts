import { snapToQuestionStep } from '../shared/stats.js';
import type { Question } from '../shared/types.js';

export { MIN_REAL_FOR_PURE_MEDIAN } from '../shared/progress.js';

export const PRIOR_LABEL = 'Early guesses from the dev team';

/**
 * Three dev-team early guesses per question: our written default, one a bit lower, one a bit higher.
 * They are fixed per question, never stored as player answers and never counted in "players".
 */
export function priorsFor(q: Question): number[] {
  const range = q.max - q.min;
  return [q.defaultValue - range * 0.1, q.defaultValue, q.defaultValue + range * 0.15].map((v) =>
    snapToQuestionStep(q, v)
  );
}
