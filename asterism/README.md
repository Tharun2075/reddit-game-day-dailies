# ASTERISM

A daily star puzzle. Each night has one shared sky. You connect stars to find the
constellation, draw your own and vote; the top drawing becomes tomorrow's puzzle.

## How to play

1. Open tonight's post, tap Play and connect stars with lines, then Check (3 tries, with hints).
2. The reveal lights the real figure and names its creator.
3. Draw your own constellation (3 to 12 lines), name it, and vote for a favourite.
4. Share is optional and posts only when you tap it.

## Architecture

- `src/client`: TypeScript canvas webviews (`splash.ts`, `game.ts`, `renderer.ts`, `sound.ts`), built by vite.
- `src/server`: `index.ts`, routes in `routes/` (`api`, `menu`, `scheduler`, `triggers`), Redis access in `core/store.ts`.
- `src/shared`: sky generation, votes, rollover, lifecycle, approval, rules and protocol types (pure, unit tested).

## Scheduler and Redis

Both tasks call `/internal/scheduler/daily`: `daily-rollover` (`0 0 * * *`) and `daily-catchup` (`17 * * * *`, repeats the rollover safely if midnight was missed).
Rollover promotes the most-voted drawing (ties go to the earlier one), else a seed figure.
Keys: `puzzle:<date>`, `entries:<date>`, `entry_by:<day>`, `entry_names:<day>`, `votes:<date>`,
`vote:<date>:<user>`, `solve:<day>:<user>`, `streak:<user>`, `post:<day>`, `review:<day>`,
`day:<date>:promoted`, `shared:<day>`, `scoreThread:<postId>`, `thread:<postId>`.

## Moderator menu items

- "Asterism: post today's sky": posts tonight's puzzle if missing.
- "Asterism: remove a constellation" (subreddit or post): removes one of tonight's entries.
- "Asterism: approve next constellation": approves the held entry for the next day.
- Setting: give winning creators a "Cartographer" user flair (off by default).

## Tests

`npm ci && npm test` (node test runner on `tests/*.test.ts`). `npm run type-check`, `npm run lint`, `npm run build` also exist.
