// Daily post job, kept free of Devvit imports so tests can drive it with fakes.
// Two rules make a missed post impossible to lock in:
//   1. the post:<D> gate is released when posting throws, so the next run (hourly catch-up cron, install, first visit) retries;
//   2. a failed rollover never skips the post: the puzzle is made lazily by ensureDay anyway.

export const postGateKey = (day: string): string => `post:${day}`;

export interface PostGate {
  claim(key: string): Promise<boolean>;
  release(key: string): Promise<void>;
}

/** Run submit at most once per day; on failure free the gate so a later run can post. null = already posted. */
export async function postOnce<T>(gate: PostGate, day: string, submit: () => Promise<T>, force = false): Promise<T | null> {
  const key = postGateKey(day);
  if (!force && !(await gate.claim(key))) return null;
  try {
    return await submit();
  } catch (err) {
    if (!force) await gate.release(key);
    throw err;
  }
}

export type DailyResult<R, P> = { rolled: R | null; post: P | null; errors: string[] };

/** Rollover first, then the post, which runs even when the rollover threw. */
export async function runDaily<R, P>(rollover: () => Promise<R | null>, post: () => Promise<P | null>): Promise<DailyResult<R, P>> {
  const errors: string[] = [];
  let rolled: R | null = null;
  let made: P | null = null;
  try {
    rolled = await rollover();
  } catch (e) {
    errors.push(`rollover: ${String(e)}`);
  }
  try {
    made = await post();
  } catch (e) {
    errors.push(`post: ${String(e)}`);
  }
  return { rolled, post: made, errors };
}
