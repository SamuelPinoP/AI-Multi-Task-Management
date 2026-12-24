# House rules

Rules for everyone who works in this repository, people and AI coding agents alike. `CLAUDE.md` loads this file for Claude Code; other agents read it directly.

## Start here

The work order is the [roadmap project](https://github.com/users/SamuelPinoP/projects/5). Take its top "Now" item whose blockers are closed, or the issue the owner names. New issues go on it. Other sessions work at the same time, so check open PRs and branches first.

Each fact has one home: rules here, guides in `docs/`, the order on the roadmap, plans and decisions in issues and PRs. Link to it instead of copying it, and keep no handoff, plan or notes files, in the repository or outside it. GitHub wins over any copy.

Claude Code loads the guide for a folder (`tests/`, `prisma/`, `src/`, `src/lib/ai/`) when it reads a file there; other agents follow the "before" lines:

- Before you set up, make a worktree or run on Windows or in a cloud sandbox, read [`docs/development.md`](docs/development.md).
- Before you write or run tests, read [`docs/testing.md`](docs/testing.md).
- Before you touch the schema or a migration, read [`docs/database.md`](docs/database.md).
- Before you write code, read [`docs/conventions.md`](docs/conventions.md).
- Before you change CI, a deploy, storage or a job, read [`docs/ci-and-deploys.md`](docs/ci-and-deploys.md).
- Before you touch the AI agent, read [`docs/ai-agent.md`](docs/ai-agent.md).

## Rules

- **AI agents print no text while they work.** No plan, progress note, finding or explanation before, between or after steps, not even one line. The only text is the summary at the [end](#end-of-a-session), and only what's necessary in it: what blocks you and what you need to ask go there too.
- Work the way a strong team would: the repository is public, so follow common industry practice and never put secrets or personal data in it.
- Free tiers only; only the owner runs live AI evaluations.
- Never sign in or create data on production.
- Never ask for a key, token or password. When work needs one, or anything else only the owner can give (an account, a dashboard setting, a decision), carry on with what isn't blocked and say so in one line of the summary.
- Ask the owner before a new dependency, a behavior change, a non-additive migration, touching production data or spending money.
- Prove a bug with a failing test before fixing it. Fix causes; never weaken a test. Don't poll CI.
- AI Multi in a phone's browser and its [Android app](https://github.com/SamuelPinoP/Multi) stay identical ([what that means](https://github.com/SamuelPinoP/Multi/issues/893)). Whoever changes what people see or can do on a phone opens the twin issue in the same session: the same change for the app, in [the app's repository](https://github.com/SamuelPinoP/Multi/issues). The twin goes in [the project both apps share](https://github.com/users/SamuelPinoP/projects/7), and the two issues link to each other.
  - The same goes for behavior that both apps work out by themselves: the order of lists, dates, repeats, the planner and quick add (shared examples: [#785](https://github.com/SamuelPinoP/AI-Multi-Task-Management/issues/785)).
  - What needs no twin is in [the epic](https://github.com/SamuelPinoP/Multi/issues/893), under "What stays different, on purpose".

## Keep sessions small

Every step resends the whole conversation, so the number of steps and their size are the cost.

- Send long test runs to a file and read the summary and failures.
- Search with `grep`, and read big files by section.
- Batch commands that don't depend on each other into one step.
- Take screenshots only to prove a visual change, and look at each one once.
- Before the end, run only the specs you touch; run `npm run evidence` once, on the final commit, and again only if the code changes after it.
- One issue per session, started fresh: after a long pause, start a new session that links to the PR instead of resuming. Start build sessions at high effort, keep max for hard design or debugging, and run one big session at a time.

## Issues

Every issue is a ticket someone else could pick up without asking questions.

- **Templates:** open issues from a template in [`.github/ISSUE_TEMPLATE/`](.github/ISSUE_TEMPLATE): bug, feature, chore or epic. With `gh issue create`, use the same sections.
- **Title:** the problem or the outcome, in plain words. Roadmap items start with their ID, for example "[TREE-04] A better tree canvas".
- **Body:**
  - **Summary:** one or two sentences.
  - **Background:** links to the code, PRs and related issues.
  - **Acceptance criteria:** a checklist someone can test.
  - **Out of scope**, when it prevents a misunderstanding.
  - **Open questions** or **Blocked on:** anything that waits on a decision or on the owner.
  - **Details:** estimate (S, M, L, XL), migration, free-tier impact, related issues.
  - Bugs add steps to reproduce, and the expected and actual results.
- **Keep the requester's words.** When rewriting someone's issue, keep their text in a collapsed "Original request" block at the end.
- **Labels:**
  - Exactly one `type:` (bug, feature, chore, epic, docs).
  - One or more `area:`.
  - Exactly one `priority:` (high, medium, low).
  - `status: needs info` while the issue waits on a decision or on the owner.
  - The workflows rely on the names `maintenance`, `downtime` and `security-audit`; never rename them.
- **Size:** one issue should fit in one PR. Bigger work is an epic (`type: epic`) whose pieces are sub-issues. Split an issue that bundles unrelated problems, and link the pieces to each other.
- **Owner:** every open issue has an assignee.
- **Closing:**
  - A PR that finishes an issue says `Fixes #N`.
  - Close an issue as soon as the PR that finishes it merges and deploys green. Never keep one open for manual testing or QA: the owner tests PRs as they go. The same goes for the last `Part of #N` PR, and for an epic once its last piece merges.
  - When closing by hand, start the body with a "Resolution" note naming the PRs and anything left undone. Leftover work gets its own issue, linked from the note. A step left for the owner outside the code, such as an environment variable to set, goes in the note, and the owner is told, not in an open issue.
  - Close dropped work as "not planned".

## Pull requests

When an AI agent finishes an issue, it opens a pull request without being asked, and leaves merging to the owner: it never merges a pull request or turns on auto-merge.

Every pull request description follows [`.github/pull_request_template.md`](.github/pull_request_template.md), in this order: **Description**, **Testing evidence**, **QA**. GitHub fills the template in for PRs opened on the website; with `gh pr create --body-file`, start from the template yourself. AI agents write all three sections without being asked (#231).

Give the PR a title that says what changes for the user, in plain words.

### 1. Description

- What changed and why, in words someone who doesn't read the code can follow.
- The issue: `Fixes #N` only when the PR finishes the whole issue, otherwise `Part of #N`.
- Screenshots or a short video for visible changes, desktop and phone. Link the committed visual references (`tests/visual/__screenshots__/<name>-linux.png?raw=true`) when they cover the page; otherwise send the images to the owner and say so.
- **Deploy notes**, one line each, writing "None" rather than leaving a line out:
  - Migration: what it adds. Migrations stay additive.
  - New env vars: each one, and whether it's set in Vercel. The production build fails without them.
  - Free-tier cost: extra requests, polling, storage or emails, measured against the free plans (Vercel Hobby, Neon Free, Cloudflare R2, Gmail).
  - Rollback: "Revert this PR", or what else it takes (for example, a migration that stays behind).

### 2. Testing evidence

Every automated check you ran on the PR's final commit, with its numbers.

- Run `npm run evidence` and paste the table it prints. It runs lint, typecheck (`tsc --noEmit`), unit tests in UTC and four more time zones, storage tests and the Radix check, and counts files, rules and tests for each.
  - `npm run evidence -- --build` adds the production build.
  - `npm run evidence -- --e2e tests/e2e/<name>.spec.ts ...` builds, then runs those Playwright specs against the build with `TZ=UTC`, like CI. `--e2e` alone runs every spec. Set `E2E_PORT` when port 3100 is taken.
- Copy the numbers; never round or guess them.
- Name anything you didn't run and why (for example, "E2E: only the 3 specs this touches; CI runs all of them").
- If a later commit changes the code, run it again and update the table.

### 3. QA

The steps a person takes in the app to see that the PR works, each with what it proves. QA comes last.

- Write each step as actions, the result to expect, and what that proves:
  - [x] In the sidebar, click **+** next to Projects, name the project "QA test" and click **Create project**. "Project created" shows, and the project opens and appears in the sidebar. *Proves projects can be created.*
  - [x] On the Projects page, open "QA test"'s **More actions** menu, click **Delete**, then **Delete project**. It disappears from the page and the sidebar. *Proves projects can be deleted.*
- Cover the main path, at least one edge case or error, and the phone layout when the UI changed.
- Tick the steps you carried out yourself and say where: a local production build or the Vercel preview. Leave the rest unticked for the reviewer. Never sign in or create data on production.
- When nothing in the app changes (CI, docs, scripts), give the steps that show the change works instead.

## End of a session

An AI agent ends its work with one short summary for the owner, the only text it prints:

- What changed, with the PR link.
- What's next.
- **Still pending:** first what waits on the owner, then what waits on an AI agent, each in plain words the owner can act on without asking.

Anything that must outlast the session goes in an issue, a PR or these docs.

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
