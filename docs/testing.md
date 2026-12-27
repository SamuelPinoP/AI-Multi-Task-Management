# Testing

What to run, and the traps that waste time. The README's [Testing](../README.md#testing) section describes what each suite covers; [database.md](database.md) sets up a database.

## Commands

```
npm run typecheck
npm run lint
npm run test:unit        # node:test files listed in package.json
npm run test:unit:zones  # the unit tests again in four time zones; CI runs both
npm run test:storage
npm run test:e2e         # Playwright; E2E_SERVER_MODE=start tests the production build
npm run test:visual      # screenshot comparison; references are made on Linux in CI
npm run evidence         # the PR's testing-evidence table (see below)
npm run agent:eval -- --provider reference   # the AI evaluations' replay; see docs/ai-agent.md
npx next build
```

`npm run verify:storage` checks the live storage bucket and needs production keys: only the owner runs it.

## Writing tests

- **Logic:** a `node:test` file next to the code, added to the `test:unit` script. Date code also passes `npm run test:unit:zones`.
- **Limits on work:** a test that a hostile text takes little work to read measures it with `processorTime()` (`tests/processor-time.ts`), never on the clock, which also runs while the test waits for its turn on a busy computer (#840).
- **Flows:** a Playwright spec in `tests/e2e/`. New pages go in the page list of `tests/e2e/accessibility.spec.ts`; a phone spec goes in the phone project's `testMatch` in `playwright.config.ts`.
- **Production build:** run e2e against one, because a busy dev server loses clicks before hydration: `npx next build`, then `E2E_SERVER_MODE=start E2E_PORT=31xx node scripts/run-playwright-e2e.mjs <specs>` with `DATABASE_URL` set and `TZ=UTC` like CI. The runner doesn't build. In a cloud sandbox, set `E2E_CHROMIUM_PATH` ([development.md](development.md#cloud-sandboxes)).
- **Evidence:** on the final commit, alone, run `npm run evidence` and paste its table into the PR. It runs lint, typecheck (`tsc --noEmit`), the unit tests in UTC and four more time zones, the storage tests and the Radix check, and counts files, rules and tests for each. `-- --build` adds the production build; `-- --e2e tests/e2e/<name>.spec.ts ...` builds, then runs those specs against the build with `TZ=UTC`, like CI (every spec without names; set `E2E_PORT` when port 3100 is taken). Say that CI runs every spec on every push.
- **What to run:** a change that every page runs (the app shell, a provider, a page-wide listener such as the AI's focus keeper) touches every spec. Run them all before pushing it (`npm run evidence -- --e2e`), and again after any later code change: `new-task-popup.spec.ts` broke in CI when only the AI's specs had run (#610).
- The e2e server always runs with `EMAIL_PROVIDER=disabled`, and previews run with Preview's variables, so `@smoke` tests must hold whether a switch such as `GUEST_LOGIN_ENABLED` is on or off.

## e2e traps

- Every test timing out at the first heading ("Good morning", or on a phone the date) means the database is down. Check `pg_isready`.
- "Cannot find module …\.next\server\app\page.js" means a missing or stale build. A local `next start` can die mid-run (`ERR_CONNECTION_REFUSED` on every remaining test; the runner prints the server's exit code), and the first test or two on a cold server can flake: re-run before suspecting the change.
- A preview's smoke tests load every spec to find the `@smoke` ones, in a checkout without a generated Prisma client. A spec that imports `@prisma/client` at the top stops them all with "Cannot find module '.prisma/client/default'": import it inside the test, as `signup-summary.spec.ts` does (#699).
- On Windows, one test failing with `worker process exited unexpectedly (code=3221226505, signal=null)`, a different one each run, means Node is older than 24.16.0, which crashes at random in a TCP connect ([Windows](development.md#windows), #712). Upgrade Node; until then, re-run that spec.
- The AI's allowance for everyone (`AI_APP_DAILY_REQUESTS`) counts the day's requests of every account in the database, so after two or three full runs on one database in a day, the AI's tests fail with "The AI assistant has reached today's limit for everyone". Give each full run a new database ([database.md](database.md)).
- Playwright announces a page's WebSocket (`page.on("websocket")`) only once its handshake request goes out, so right after `page.clock.runFor()` a socket the page just opened isn't in its events yet. A test that moves the clock until sockets settle counts them inside the page (`countSockets` in `live-updates.spec.ts`).
- Two runs at once need `E2E_PORT`s at least 4 apart, and clear of each other's +1000 to +1003 (the stub servers for GitHub, Google sign-in, the live-updates Worker and Firebase Cloud Messaging). 3042 to 3045 and 3187 to 3190 never work, even for one run: one of those stubs would get port 4045 or 4190, which `fetch` refuses to open ("bad port"), and tests that need it fail with `TypeError: fetch failed`. Each server can hold 20 database connections, and `list-reads.spec.ts` and `database-down.spec.ts` start one of their own (`tests/e2e/own-server.ts`): five servers at once can use up PostgreSQL's 100 ("remaining connection slots are reserved").
- Two tests run at once against a production build, as in CI, and one at a time against a dev server (#582). Tests share no account: `signUpAsAppAdmin` signs up the worker's own admin. The cron routes (`/api/cron/cleanup`, `/api/cron/reminders`) act on every account while other tests run, so don't count rows they may delete or add.
- A row a test inserts with SQL `now()` is dated by the database's clock, and the app's rows by the server's, which on Windows reads a few milliseconds behind. Find the row a request wrote by id, never as the newest (#612).
- Measure boxes only after transitions end: the sidebar narrows over 200 ms, so wait for the end state, for example `expect.poll` on `#app-sidebar`'s width.
- Messages (toasts) fade as they come, pile up and go, and axe reports the contrast of one it reads halfway. `expectAccessible` (`tests/e2e/helpers.ts`) stops those fades while axe reads. A spec that calls axe itself leaves messages out with `include`.
- Headless Chromium hides scrollbars, so a bug caused by a scrollbar's width (15 px on Windows) passes. Show them with `test.use({ launchOptions: { ignoreDefaultArgs: ["--hide-scrollbars"] } })` at the top of the spec, as `message-boxes.spec.ts` does; it starts its own browser, so it can't go inside a `describe`.
- An "it's gone" check proves nothing while a modal is open: Radix hides the rest of the page from `getByRole`, so `toHaveCount(0)` passes at once. After confirming in a dialog, wait for the toast or the dialog closing; prove a race by holding the request with `page.route()`.
- Wait for what the browser shows (a toast, a heading), not the server's state. React's hidden streaming copy can duplicate text: assert on visible text.
- A page hears of a change someone else makes only once its live-updates socket is open. A test that expects it to react waits for that first, as `listen()` in `tests/e2e/attached-files.ts` does. Another device of a person is a browser context of its own that logs in (`anotherDevice()` in `attachments.spec.ts`), or a phone: `connectPhone()` in `tests/e2e/phone.ts` signs the Android app in, and `phoneWithFiles()` in `mobile-files.spec.ts` does what the app does about files.
- A page that shows tasks asks GitHub once it's sent (#283), and a live hint draws an open page again a second or two after a change in the project. So a test that makes a sync due and then asks for one can lose the turn to its own page (#488). `sync()` in `tests/e2e/github-projects.ts` first waits for the page's answers; before a click on Sync now, call `settled(page)`. `page.goto()` ends before the page has asked for anything, so "it has all its answers" is true then too: `settled()` also waits until the page's GitHub panel has loaded (#829). The GitHub panel's switches show their new state before it's saved, and until then another click on one doesn't count.
- A chat shows a message as soon as it's sent, marked "Sending", before the server has stored it. Before another account or page reads it, wait until the message says "You" (#623).
- The AI's words show before the server has stored the answer. Before a test reloads the page or reads the database, it waits until the chat's ⋯ button (**Chat options**) works, as `answerStored(page)` in `ai-page.spec.ts` does (#830).
- `page.route()` doesn't catch where a redirect goes next: after Allow's 303, the browser dialed the routed loopback address for real and showed an error page (`ERR_CONNECTION_REFUSED`, `chrome-error://chromewebdata/`). Serve such a stop for real, as `oauth.spec.ts` does on a port the system picks.
- A clicked tab is `aria-current="page"` at once, and the page before stays on screen until the new one is there (#777): wait for something only the new page shows, such as its heading, never for the selected tab. The address isn't enough: after a click that came before the page had hydrated, it changes first. Nor is the name of a task, project or note: Home shows them too.
- Scope ambiguous lookups: two "Chat" links appear when the sidebar shows a project's pages (look inside `#main-content`); scope Calendar to the "Workspace" navigation; use `exact: true` for button names (tree handles are "Move <title>"); attachments are `input[type="file"][multiple]`.
- The account menu is a sheet on phones, opened from the picture in the top bar, or for a guest from the menu (#779). `openAccountMenu()`, `accountMenuItem()` and `accountMenuChoice()` in `tests/e2e/helpers.ts` work on every screen.
- On a computer, the AI's message box keeps the keyboard for accounts (#609): what a test types goes into it, a clicked button doesn't get the keyboard, and the box takes it back from a control the page or the test focuses (`.focus()`). Before keys meant for the page (a single-key shortcut, Tab, arrows on a control), call `leaveAiBox(page)` from `tests/e2e/helpers.ts`. It waits until the box has the keyboard, so the page has started, then presses Esc (on a phone it does nothing). In the open chat Esc closes the chat, so press Tab in the chat's box instead. Guests don't have this box, so test a pop-over as an account too: the box can close one that stays open for a guest (#828).
- Chromium turns speech into text, so an empty AI message box has a Speak button there and no Send button (#781). A test that listens calls `fakeSpeech(page)` (`tests/e2e/fake-speech.ts`) before it opens a page, or the browser would turn on the microphone and send the sound to Google; `withoutSpeech(page)` is a browser that can't listen. To try the real recognizer with a recorded voice, start Chrome or Edge with `--use-fake-device-for-media-stream --use-file-for-fake-audio-capture=<file>.wav%noloop --disable-audio-input`: without the last one it listens to the computer's own microphone.
- End date patterns such as `^Sun, Nov 1` with `\b`, or they match "Sun, Nov 15". A test that adds something for today, or compares event times with "now", runs the browser where it's midday (`test.use({ timezoneId: middayTimeZone() })` from `tests/e2e/helpers.ts`) and takes today's date from the page, or it fails when it runs just before midnight (#615).
- `signUpAndLogIn` marks the email confirmed; pass `{ confirmEmail: false }` for an unconfirmed user and `{ name }` for a fixed name.
- Changing words the UI shows can break an older test that asserts them: search `tests/` for the old words first. Chat search shows results beside the chat only at about 1440 px or wider.
- dnd-kit stops every click for 50 ms after a drag, dropped or cancelled, so a test that clicks right after one can lose the click. `cancelDrag` in `bulk-edit.spec.ts` waits for that by the page's own clock (#822).
- Watching a run's log: Playwright's list reporter prints a failure as `  x  12 [mobile] › …`, two spaces first, so match `^\s+x\s`. `npm run evidence` prints its E2E row only when the run ends.
- CI retries a failed test once. A test that passes only on retry shows "N flaky" in its shard's "Playwright Run Summary" annotation and in the report: treat it as a bug, open an issue and fix the race.
- A race with hydration (React taking over the server's page) can pass every time alone and fail in a full run. Slowing the page six times with Chrome's `Emulation.setCPUThrottlingRate`, through `page.context().newCDPSession(page)`, made #669's fail every time; its test in `ai-tickets.spec.ts` does the same. If it still fails only now and then, hold back React's work itself, as `startAfterFirstClick()` in `tab-switch.spec.ts` does (#833). A key pressed once, right after a page loads, can be lost that way: press it with `pressToOpen(page, key, opened)` from `tests/e2e/helpers.ts`, which presses it again until what it opens shows (`openSearchWithShortcut(page)` for Ctrl K).
- A race with a save passes while the database is fast. In a throwaway database, a trigger that calls `pg_sleep(1)` before each insert into the table made #830's fail every time; the issue has the SQL.
- CI runs the suite in six shards (#596, #758), each with its own job and log, and the run summary links one report merged from all of them. To reproduce one locally, `--shard=<n>/6` with `E2E_SERVER_MODE=start` picks the same tests as shard n (a dev server skips the offline tests in `pwa.spec.ts`, which moves the split).
- Every e2e server logs `pg`'s DeprecationWarning "Calling client.query() when the client is already executing a query", from Prisma, on `main` too. It breaks only in `pg` 9 (unreleased): find the caller with `--trace-deprecation` before upgrading.
- React's development checks, such as two children with the same key, log to the console only on a dev server: a test that reads the console for them fails with `npm run test:e2e` and passes in CI's production build. Pair it with a check CI runs, such as a lint rule (#653).

## Visual references

The screenshots in `tests/visual` are compared with references made on Linux in CI (`visual.yml`, "Visual regression (not required)").

- A **page change** fails it until new references exist. Push, and let the PR's own failing run finish: its report is the before and after. Then `gh workflow run visual.yml --ref <branch> -f update=true`, download the `visual-screenshots` artifact into an empty folder, and commit only the images your change touches beyond noise.
- A sidebar or app-shell change alters every desktop reference.
- A mask is the masked element's box, so over text sized by random data it changes between runs (the phone image's 0.1% limit is about 345 px). Mask a fixed-size container or fix the data (the visual accounts are all "E2E visual").
- A tool that counts every differing pixel is stricter than `toHaveScreenshot`, which ignores differences within its color threshold: check an image near the limit with Playwright's own comparison before calling it a failure.
- `task-sections-phone` shows tomorrow's date, so it drifts a little every day.
- Task numbers come from one sequence for the whole app, so a task's number depends on what ran before: a visual test that shows tasks pins their numbers with `pinTaskNumbers`.
