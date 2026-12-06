# MEDIAN

A daily game for a subreddit. Each day has 5 slider questions. You guess where the
subreddit's median answer will land, then give your own answer; the reveal shows the
histogram, the median, your guess and your vote.

## How to play

1. Open today's MEDIAN post and tap Play.
2. Move the slider to where you think the median is, then to your own answer.
3. Score is up to 100 per question for closeness, 500 a day.
4. Share is optional and posts a comment as you only when you tap it.

## Architecture

- `src/client`: React webview (`splash.tsx` inline card, `game.tsx` + `App.tsx` game), slider, histogram, share panel.
- `src/server`: routes in `index.ts`, Redis access in `store.ts`, daily post and score thread in `core/`, community suggestions in `suggestions.ts`.
- `src/shared`: question bank, types, stats, progress and score logic used by both sides.

## Scheduler and Redis

Tasks in `devvit.json`: `daily-post` (`5,35 * * * *`, creates today's post if missing, guarded by a lock key) and `pick-tomorrow` (`50 23 * * *`, picks the next day's questions from approved suggestions plus seeds).
Keys are prefixed `median:` (see `KEYS` in `src/server/store.ts`): `schedule:<day>`, `post:<day>`,
`played:<day>`, `progress:<day>`, `counts:<day>:<qid>`, `players:<day>`, `streak:<user>`,
`shared:<day>`, `score_at_submit:<day>`, `score_thread:<postId>`, plus the approved-suggestion set.

## Moderator menu items

- "MEDIAN: create today's post": posts today's game if the scheduler has not.
- "MEDIAN: suggestion status": how many suggestions wait for approval.
- "MEDIAN: approve this suggestion" (on a comment): adds a SUGGEST comment to an upcoming day.

## Tests

`npm ci && npm test` (vitest, `tests/`). `npm run type-check` runs tsc; `npm run build` runs vite.
