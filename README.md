# Three daily games for Reddit Game Day (Devvit Web)

Three small daily games that live inside Reddit posts. Each is its own Devvit Web app
(Devvit 0.15.4) with its own folder, tests and BSD-3-Clause licence.

| Game | One line | Demo post | Devpost |
|---|---|---|---|
| [MEDIAN](median/) | Guess where the subreddit's median answer lands on 5 slider questions a day. | https://www.reddit.com/r/MedianDaily/comments/1y2spzp/ | https://devpost.com/software/median-nfkx2s |
| [CREASE](crease/) | Fold a sheet, punch it once, unfold it and match the target hole pattern. | https://www.reddit.com/r/PlayCrease/comments/1y2t04c/ | https://devpost.com/software/crease-crq7kw |
| [ASTERISM](asterism/) | Connect stars into tonight's constellation, draw your own, vote; the winner becomes tomorrow's puzzle. | https://www.reddit.com/r/AsterismDaily/comments/1y2u852/ | https://devpost.com/software/asterism-vdw63k |

## Layout

Each game folder has `src/client` (webview UI), `src/server` (Express-style routes,
scheduler, Redis), `src/shared` (types and pure game logic), tests, `devvit.json`,
`package.json`, TypeScript config, `LICENSE` and a short `README.md`.

## Run a game with Devvit playtest

1. Install Node 22+ and log in: `npx devvit login` (a free Reddit account is enough).
2. `cd median` (or `crease`, `asterism`), then `npm ci`.
3. Set your own test subreddit in `devvit.json` (`dev.subreddit`) or pass it on the command line.
4. `npm run dev` runs `devvit playtest`: it uploads a playtest build and live-reloads it.
5. In the test subreddit open the subreddit menu (moderator) and pick the "post today's ..." item.

## Run the tests

`cd <game> && npm ci && npm test` (no network or Reddit login needed).

## Docs

- Devvit overview: https://developers.reddit.com/docs
- Devvit Web: https://developers.reddit.com/docs/capabilities/devvit-web/devvit_web_overview
- Redis: https://developers.reddit.com/docs/capabilities/server/redis
- Scheduler: https://developers.reddit.com/docs/capabilities/server/scheduler
- Menu actions: https://developers.reddit.com/docs/capabilities/server/menu-actions
- Playtest: https://developers.reddit.com/docs/guides/tools/playtest

All three apps are by Kandukuri AgriGroup. Licence: BSD-3-Clause (see each LICENSE).
