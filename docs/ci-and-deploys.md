# CI and deploys

How a change gets checked and shipped, and where things run. All of it fits free tiers; check any new feature against them (see `AGENTS.md`). Prefer refreshing on focus to polling (coming back to a tab costs one small request while nothing changed, #685), and slow, visible-only polling that slows down further while nothing changes (the open chat, #287) to fast: any request keeps Neon awake for 5 minutes, so polling that never stops spends its CU-hours all day. Every page is dynamic (the root layout reads the session), so each request for a page, and each prefetch of a link to one, runs a function and spends Active CPU, which Hobby caps at 4 hours a month: the app shell's and Home's links load their tab ahead only once the pointer or keyboard focus rests on one (`IntentLink`, #626), as a new link there or in a long list should; a tab opened a few minutes ago opens again without asking for it, unless something changed (#777); a link few people follow takes `prefetch={false}` (the legal links use `LEGAL_LINK_PREFETCH`); and nothing fetches on load what the page brought from the server (#601).

## Required checks

The "Protect main" ruleset requires a PR and three checks:

- `Vercel`: the preview deployment's build.
- `Lint, types, unit tests, build`: 15-minute limit. It also applies the migrations to an empty database, fails if `schema.prisma` and the migrations disagree, runs the unit tests in other time zones, fails if Radix UI is installed twice, runs `npm audit --omit=dev --audit-level=high`, and after the build fails if a function's file trace packs `docs/`, `tests/` or `.github/` (`scripts/check-function-traces.mjs`, #662).
- `Playwright (server in UTC)`: six shard jobs split the suite (`--shard=1/6` to `6/6`, two workers on each runner, 45-minute limit, a failed test retried once) and start together with the job above (#758), then this job fails unless every shard passed. It runs even when a shard fails or the run is cancelled, because a skipped job counts as passing, so a run that a newer push cancels shows it failed. From the push, the required checks took 6.6 minutes in the first run measured for #758; with two shards that waited for the job above, 15.2 to 24.6. A push starts about 10 jobs (this workflow's 7, Visual regression, CodeQL's 2) and the free plan runs 20 at once, so two pushes at a time fit: count again before adding a shard.

A newer push to a pull request cancels its run; on `main` every merge keeps its own to the end, so each commit that went live was tested (#758). Head branches are deleted on merge. Loosening a check needs the owner's OK. Dependabot's minor and patch PRs auto-merge once green, merged by a GitHub App so that `main`'s checks run after them ([below](#dependabots-merges)); majors are skipped and listed in the monthly maintenance issue. A Radix bump has to move Prisma Studio's copy too: its `overrides` entry follows the dev dependency `@radix-ui/react-toggle`, which Dependabot updates in the same PR.

Not required:

- `Playwright report`, in the same workflow: merges the shards' blob reports into one HTML report. It takes about two minutes, so the required check doesn't wait for it (#758).
- `visual.yml`, "Visual regression (not required)": screenshots on every PR and push to `main` ([testing.md](testing.md#visual-references)).
- `preview-smoke.yml`: the `@smoke` tests on every preview, the only check of a real deployment (its variables, its database and Vercel's runtime) before the merge.
- `lighthouse.yml`: Lighthouse on `/`, `/login` and `/signup` of a deployment you name (accessibility below 95 fails), on demand: Actions → Lighthouse → Run workflow. Until #663 it ran on every preview, but its one failing check repeated CI's accessibility spec (axe on those pages and every other), and each run spent about 3 seconds of Active CPU.

## Dependabot's merges

`dependabot-auto-merge.yml` turns on auto-merge for Dependabot's PRs as a GitHub App, so GitHub merges them as that App and then runs CI, Visual regression and the Security audit on `main`, as it does after a person's merge. Until #696 it used the built-in `GITHUB_TOKEN`, and GitHub starts no workflow for what that token does: after Dependabot's merges, `main` ran only CodeQL, which GitHub starts itself. A run that Dependabot starts gets only Dependabot secrets, so the App's client ID and private key are the Dependabot secrets `MERGE_APP_CLIENT_ID` and `MERGE_APP_PRIVATE_KEY`. Without them the workflow fails, and the PR waits for a person to merge it.

To set up the App, or replace its key, the owner:

1. Registers it with [this link](https://github.com/settings/apps/new?name=AI%20Multi%20Dependabot%20merge&description=Merges%20Dependabot%27s%20pull%20requests%20so%20that%20main%27s%20checks%20run%20after%20them&url=https%3A%2F%2Fgithub.com%2FSamuelPinoP%2FAI-Multi-Task-Management&public=false&webhook_active=false&contents=write&pull_requests=write), which fills in a private App with no webhook and read and write access to contents and pull requests.
2. Installs it: on the App's page, **Install App**, then **Install**, **Only select repositories** and this repository.
3. Copies the App's **Client ID** from its **General** page (it starts with `Iv`), then on **Credentials** → **Key pairs** clicks **New key**, which downloads the private key as a `.pem` file. The App needs no client secret.
4. Sets the two secrets, then deletes the `.pem` file:
   ```
   gh secret set MERGE_APP_CLIENT_ID --app dependabot
   gh secret set MERGE_APP_PRIVATE_KEY --app dependabot < <the .pem file>
   ```
   PowerShell has no `<`: `Get-Content -Raw <the .pem file> | gh secret set MERGE_APP_PRIVATE_KEY --app dependabot`.

## Deploys

- Production runs on Vercel Hobby (non-commercial use only; 1M function calls and 4 hours of active CPU a month) with Node 24. Every merge to `main` deploys with `npm run vercel-build`: env validation, `prisma validate` and `generate`, the deploy migrations, then `next build` (Turbopack). Every PR gets a preview deployment.
- **Functions storage:** Hobby also allows 10 GB of it: the functions of every deployment Vercel keeps, about 17 MB each before #662, for as long as the project's Deployment Retention Policy keeps them. A file a function doesn't need costs that space in every deployment, which is why CI checks the traces.
- **Deploy migrations:** `scripts/migrate-deployment-database.ts` runs `prisma migrate deploy` in production and preview builds. Production skips it when the record in R2 shows every migration already applied (`ALWAYS_RUN_MIGRATIONS=true` forces it). Prisma's CLI uses `DATABASE_URL_UNPOOLED` (`PREVIEW_DATABASE_URL_UNPOOLED` on previews), because its advisory lock outlives a pooled session; the app keeps the pooled URL. It waits up to 30 seconds to connect (`connect_timeout=30`, unless the address sets its own): Neon wakes a database that has had no connections for 5 minutes on the next one, which can take longer than Prisma's default of 5 seconds, and the build then failed with P1001 (#660).
- **Env vars:** every variable a change needs must be set in Vercel before the merge, or the production build fails (`scripts/validate-deployment-env.mjs` lists them). The owner enters every secret.

## Where things run

- **Databases:** production is Neon through Vercel Storage (Free: 1 GB, 100 CU-hours a month, and 5 GB a month of data sent, the daily backup's too; past that, Neon suspends the database until the next month or an upgrade). Lists of tasks read only what they show to stay under it ([conventions](conventions.md#in-the-code), #768). Previews have their own Neon database (`PREVIEW_DATABASE_URL`), migrated by every preview build; keep `@smoke` tests read-only anyway. Local is whatever `DATABASE_URL` points at.
- **File storage:** production uses a Cloudflare R2 bucket (8 GB in total, 500 MB per user, no uploads for guests). It also holds backups, calendar feeds, the deploy-migration records, and files on notes and tasks while they wait for people's devices (#743; `waiting-files/`, 7 days at most, with a lifecycle rule of its own). Previews and local use the `local` provider; on a preview with its own database, a file attached to a note or task stays on the device that added it. See [aws-s3-storage.md](aws-s3-storage.md) for the S3 option.
- **Scheduled jobs:** Vercel Cron (`vercel.json`): a backup to R2 at 07:00 UTC (newest 30 kept; `npm run restore:database`), cleanup at 09:00 (also deletes guests 30 days after their last visit), due-soon reminders at 13:00 (on Mondays it also emails the admins how many people signed up, #699). GitHub Actions: `uptime.yml` every hour, at 17 past (a "downtime" issue that closes itself; it reaches only the pages' function, since starting a sleeping one spends Active CPU, #663), `maintenance-report.yml` on the 1st (a "Monthly maintenance check" issue; asking an agent to work through the latest one hands it over), `security-audit.yml` daily (one `security-audit` issue for high and critical advisories).
- **Live updates** (#496): a Cloudflare Worker in `realtime/`, on the free plan (100,000 requests a day, shared by everyone; past it, connections fail and pages refresh on return as before). The owner deploys it by hand (`npm run deploy` in `realtime/`); CI only type-checks and unit-tests it, and the e2e tests use a stand-in (`tests/e2e/realtime-stub.ts`). The app reaches it through `REALTIME_URL` and `REALTIME_SECRET`, read at run time, so changing them needs a redeploy but no new build settings; without them nothing connects. Changing the secret means setting it in the Worker and in Vercel together.
- **Push messages to the Android app** (#689): Firebase Cloud Messaging, which is free. The app reaches it with `FIREBASE_SERVICE_ACCOUNT`, the key file of a service account of the app's Firebase project (the one its `google-services.json` comes from), read at run time, so changing it needs a redeploy but no new build settings; without it no phone gets messages. The e2e tests use a stand-in (`tests/e2e/fcm-stub.ts`), and the deploy check refuses `FCM_API_URL`, its address, in Production.
- **Email and sign-in:** Gmail SMTP in production (about 500 a day; Brevo is supported), disabled in Preview. Sessions and passwords are the app's own; Google sign-in, public signup and guest mode are on in Production.

## Gotchas

- **A red "Vercel" check:** read the build log first (Vercel's deployment events, or the deployment's page); don't push empty commits to retry blind. A failing preview shows fewer checks, because the smoke tests skip without a live preview: an effect, not the cause.
- `npx playwright install --with-deps` sometimes spends over 10 minutes on apt and hits the job's limit: `gh run rerun --failed`.
- CI and deploys can start late: GitHub incidents delayed pushes by about 30 minutes, and Vercel can lag 10 to 12 minutes or skip a push (merging `main` in again retriggers it).
- **A "Startup failure" with no jobs**, whose annotation says "An unexpected error has occurred" and gives a request ID, is GitHub failing, not the repository: look for an Actions incident on [githubstatus.com](https://www.githubstatus.com). GitHub won't re-run such a run ("This workflow run cannot be retried"); the next push starts it again. CodeQL on `main` hit one in GitHub's December 7 incident (#696).
- **Don't poll CI.** `gh pr checks --watch` exits on a network timeout as if done. Check once, or let the app report it.
- `npm audit --omit=dev --audit-level=high` fails every PR while `main` has a high or critical advisory, even in an untouched package. The daily `security-audit.yml` files the issue; fix it with an `overrides` pin in `package.json`.
- Lighthouse records request headers, including the preview bypass secret, so `scripts/scrub-lighthouse-reports.mjs` removes it before upload. `actions/upload-artifact` skips hidden folders such as `.lighthouseci/` without `include-hidden-files: true`.

## Stacked PRs

Stack each PR on the one that merges before it. When the base merges, GitHub retargets the next PR to `main`, which runs no CI and leaves it blocked: merge `main` in, push, and re-run its evidence before the owner merges it. It is ready when `git diff --stat origin/main <head>` shows only its own files. Merging a PR before its base lands it in the base's branch.

To merge into a branch no worktree has checked out: `git merge-tree --write-tree`, `git commit-tree -p <branch> -p <other>`, then `git update-ref`.

## After a merge

1. The production deployment for the merge commit succeeded:
   ```
   gh api "repos/<owner>/<repo>/deployments?sha=<merge sha>&environment=Production" --jq '.[0].id'
   gh api "repos/<owner>/<repo>/deployments/<id>/statuses" --jq '.[0].state'   # success
   ```
2. `/` and `/login` on the production URL answer 200. Production checks stay read-only: status codes, deployment state and build logs; never sign in or create data there.
3. For a migration, the build log shows it applied.
4. Close the issues the PR finished, if GitHub didn't ([`AGENTS.md`](../AGENTS.md#issues), "Closing").
