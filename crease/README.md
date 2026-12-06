# CREASE

A daily paper-folding puzzle. You see a sheet with a hole pattern. Fold a blank sheet
1 to 3 times, punch it once, unfold it and try to match the pattern.

## How to play

1. Open today's Crease post and tap Play, study the target card.
2. Fold (vertical, horizontal or diagonal), then punch once through every layer.
3. Unfold: green rings are matched holes, red rings are misses. 3 tries per UTC day.
4. Maker mode lets you fold and punch your own puzzle and post it for others.

## Architecture

- `src/client`: plain TypeScript webviews (`splash.ts`, `game.ts`), bundled by esbuild into `public/`.
- `src/server`: `server.ts` and `index.ts` (routes, menu, scheduler, triggers), `db.ts` (Redis layer), `names.ts`.
- `src/shared`: puzzle generation and fold logic (`crease.ts`, `logic.ts`), API types, thread text, guards, sound.

## Scheduler and Redis

One task in `devvit.json`: `daily-post` (`5,35 * * * *`) creates the day's post once, guarded by `daily-lock:<dateKey>`.
The Redis layout is documented at the top of `src/server/db.ts`: `post:<t3>`, `daily-posts`
(date to post), `user:<t2>:streak`, `user:<t2>:daily:<dateKey>`, `user:<t2>:solved`,
`puzzle:<id>`, `community` (sorted set), `stats:<id>` and `stats:<id>:users`, `scoreThread:<t3>`, `shared:<t3>`.

## Moderator menu items

- "Post today's Crease": creates today's puzzle post if it is not up yet.
- Subreddit setting: show the daily streak as user flair (off by default).

## Tests

`npm ci && npm test` runs type check, biome lint, unit tests (`src/**/*.test.ts`, node test runner) and build.
