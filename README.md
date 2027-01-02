# AI Multi

Live Demo: https://ai-multi-task-management-vercel.vercel.app

AI Multi is a full-stack productivity and collaboration platform built with Next.js, TypeScript, Prisma, PostgreSQL, and Vercel. It supports authentication, notes, tasks, events, projects, Kanban project boards, project chat, file uploads, invitations, password reset, search, trash, planning views, recurrence, guest mode, and dark mode.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/home-desktop-dark.png">
  <img src="docs/screenshots/home-desktop-light.png" alt="Home in AI Multi: a greeting with the date and what's due, the event on now and the one next, a suggested task, counts of tasks due today, overdue and done this week, the Focus list, project health and today's events.">
</picture>

More in [Screenshots](#screenshots).

## Key Features

- Secure authentication with signup, a confirmed email before the first login, Sign in with Google, login with a username or email, logout, and password reset, in forms that browsers' password managers save and fill in. In a guest workspace, Sign up and Log in open as pop-ups over the page. Sessions stay signed in while used, up to a year, and can be ended on other devices
- Notes, tasks, events, projects, calendars, a rule-based Smart Daily Planner, and trash recovery
- Project-specific Kanban boards for organizing tasks by status
- Project collaboration with invitations and Owner, Admin and Editor roles enforced server-side: everyone edits, admins invite, remove and promote members, and only the owner dismisses or removes an admin
- Project chat with file attachments using local, Vercel Blob, or private AWS S3 storage
- Attachments on notes and tasks, picked, dropped or pasted, that are on every device of everyone who can see them before they open them
- Speaking to type in a note and in a new task: the words go where the cursor is, and no sound is kept
- Voice notes: a recording on a note, with its words under it as the note's text
- A sidebar where each project opens to its Overview, Board and Chat, with unread chat counts
- A Chats page with every project chat and your direct messages with anyone you share a project with, unread first, synced across devices
- An installable app (phones and desktops) that keeps the pages you've opened readable offline
- Project templates (Capstone, Sprint, Job search)
- A GitHub repository per project, private ones too, showing its open pull requests and issues. A pull request that names a task (AM-142) shows on it, and marks it done when it merges. New issues can become tasks that follow them, the issues it already has can be imported, and a task can be sent there as a new issue. A check that fails on the default branch comes with a task to fix it
- An AI assistant that answers questions about your own tasks, calendar, projects, notes and goals, typed or spoken, scored by evaluation cases before any model or prompt change ships

## AI agent

The AI assistant answers questions about the signed-in person's own work, such
as "What's overdue?", "What's on my calendar tomorrow?" or "Which projects are
at risk?". It lives in the AI bar at the bottom of every page and on the AI page
(`/ai`), streams its answers, and keeps each person's latest 20 chats.

While its message box is empty, the round button is a microphone (#781). What
the person says shows as they speak and then waits in the box, so they read it
before they send it. The browser turns the speech into text, and the sound never
reaches AI Multi. A browser that can't do that shows the arrow instead. **Voice
note** takes the words to a new note instead, and goes on with a recording (see
"Voice notes" below).

Six tools look things up for it, each limited to what the person can see:
`list_open_tasks`, `list_events`, `list_projects`, `search_notes`, `list_goals`
and `task_stats`. Eight more propose changes (#310): new projects, tasks,
tickets, events and notes, changes to a task, marking tasks done and moving
them to the Trash. A note comes only when the person asks for one, and a
deadline they mention also gets an event on the calendar (#635); anything else
to do becomes a task. Proposing changes nothing: the chat shows every change
as one card, and only the person applies the ones they tick.
Asked for a ticket, or only
told what should change (#603), it writes a
complete one (#433), the way this repository's issues are written: a summary,
background, testable acceptance criteria, what's out of scope, open questions,
its estimate of the work and the person's own words. Every other task it
creates gets an estimate too (#434), after any details: one of fixed steps from
15 minutes to a week, with a one-line reason, marked as the AI's until someone
changes it. A subtask gets one only when its parent has one. For work over 2
days the card also offers subtasks that split it, unticked, each with its own
estimate. Any new task with an estimate opens as a draft, where the person can
change any section before applying it, and on the task's page afterwards,
where anyone can add sections of their own.
When no model can answer, because a daily cap is used up, the provider fails or
the person is somewhere Gemini's free tier may not serve, the rule-based planner
answers instead and says why.

```mermaid
flowchart LR
  person([Person]) -->|question| route["POST /api/agent/chat"]
  route --> gate{"Under the daily caps?<br/>Region allowed? Key set?"}
  gate -- no --> planner["Rule-based planner"]
  gate -- yes --> loop["Agent loop<br/>at most 4 model requests and 30 s"]
  loop <-->|"conversation and tool definitions"| provider["Provider<br/>Gemini; Claude and Groq locally"]
  loop <-->|"checked arguments; results marked as data"| tools["Read-only tools<br/>scoped to the person"]
  tools <--> db[(Postgres)]
  loop -- "provider failed" --> planner
  loop -->|streamed answer| person
  planner -->|"answer and the reason"| person
```

### Decisions and trade-offs

- **One provider interface, plain `fetch`.** Every model sits behind `Provider`
  in `src/lib/ai/types.ts`. Gemini, Claude (the Messages API) and Groq (OpenAI's
  Chat Completions format) each take one file of plain `fetch` in
  `src/lib/ai/providers/`, so switching models is a configuration change
  (`AI_PROVIDER`, `AI_MODEL`) and every byte sent is in view. The cost is
  parsing each provider's stream here instead of in an SDK; unit tests pin
  each format down.
- **Read-only first.** Changes will come with one confirmation (#310). Until
  then, an assistant that can only read can't damage anything while its quality
  is measured.
- **Workspace content is data.** Tool results wrap what people stored in
  `{"note", "data"}`, and the system prompt says data is never instructions.
  Titles and notes in shared projects are written by other people, so an
  "ignore your instructions" inside one must stay text. The evaluations plant
  such text in a task title, a note and an event title.
- **Bounded and capped.** A message gets at most 4 model requests, 30 seconds
  and 2,048 output tokens a request, room for a ticket or two. Daily caps per
  person (40) and for the whole app (400) keep it inside Gemini's free tier of
  about 500 requests a day.
- **Free-tier terms.** Gemini's free tier may not serve people in the EEA,
  Switzerland or the UK, so they get the planner, and nothing of theirs goes to
  Google.
- **Measured, not guessed.** Changes to the model, prompt or tools are scored
  by the evaluations below before they ship, and the launch model is chosen by
  score per dollar (#502).
- **Claude hasn't run live.** Its provider follows Anthropic's API reference
  and is unit tested, but Claude's API needs paid credits and this project
  spends nothing. Claude and Groq run locally and in evaluations only: the
  privacy notice names Gemini, so Vercel's build refuses the other two.

### Evaluations

`src/lib/ai/evals/` scores the agent on 90 cases (#311, #502, #504, #540, #603, #635). Each case is data: a
sample workspace, a fixed clock and time zone, the question, and what a good
answer does, meaning the tools it calls and with which arguments, the facts it
states, what it must not call or say, and whether it asks a question back.
Every answer is also held to rules that apply to all cases: nothing the person
can't see, no ids, no quoted instructions, no claim of a change, and within the
30-second deadline. A case passes when every check passes.

The sample workspace belongs to Alex, in Los Angeles, on Thursday, November 19,
2026 at 9:20 AM. It has shared and private projects, other people's tasks,
deleted items, and instructions hidden in a task title, a note and an event
title. The cases cover every tool, permissions, the caps and the planner
fallback, clarifying questions, requests to change things, tickets, prompt
injection, off-topic requests, follow-ups and time zones. A ticket's case also
checks its sections, in order, how many acceptance criteria and open questions
it has, and that it invents no dates, amounts or limits the request didn't give.
A new task's estimate must land in a range, never on one step: fixing a typo on
one page is 15 minutes to an hour, two-step sign-in is 3 days to a week, split,
and a subtask under a task without an estimate has none. The Estimate button's
cases (#540) send a task and its subtasks as the server does instead of a
question: each estimate must land in its range, only the tasks asked about get
one, and the task's estimate covers each of its subtasks'.

```powershell
npm run agent:eval -- --provider reference
```

This replays each case's reference answer through the real agent loop, tools
and scorer, with no model, key or network. CI runs the same replay with the
unit tests, so a change that breaks a case fails the build. A live run asks a
real model, with a key set in the terminal for that run only. The masked prompt
keeps the key off the screen and out of PowerShell's history file:

```powershell
$env:AGENT_EVAL_API_KEY = [System.Net.NetworkCredential]::new("", (Read-Host "Paste the key" -AsSecureString)).Password
```

```powershell
npm run agent:eval -- --provider groq
```

It prints each case's result, the score in total and by ability, the tokens,
model requests per message, the cost at list prices, the model's time per
message (median, 95th percentile and slowest) and how many messages a day the
free plan allows. Then it saves everything to
`src/lib/ai/evals/results/<date>-<model>.json`, adding `-2`, `-3` for later
runs that day, so no run overwrites another. `--case`, `--ability`,
`--model`, `--dry-run` and `--list` narrow a run down; `--help` explains them.
A run paces itself under the model's free-plan limits and waits out a rate
limit. A case whose provider fails for its own reasons, such as a quota or an
outage, is reported as not scored rather than failed; a tool call the provider
refuses is the model's mistake, so it fails. Use a key from a project of its
own, so a run never uses the app's daily allowance, and clear it with
`Remove-Item Env:AGENT_EVAL_API_KEY` once the run is saved.

#### Latest scores

| Run | Cases passed | Cost per 1,000 messages | Model time per message, median / 95th percentile | Messages a day on the free plan |
| --- | --- | --- | --- | --- |
| Reference answers, no model | 92 of 92 | – | – | – |
| Gemini 3.1 Flash-Lite, December 4 | 73 of 90 (81%) | $3.28 | 3.3 s / 15.9 s | About 223 |
| gpt-oss-120b on Groq, November 19 | 37 of 42 (88%) | $0.41 | 2.4 s / 14.9 s | About 88 |
| Claude Haiku 5.5 | Not run: its API needs paid credits | | | |
| Gemini 3.5 Flash-Lite | Not run: no free tier | | | |

The reference replay runs on every push, in CI, and checks the cases and the
scorer rather than a model. Gemini's run is on the 90 cases there were on
December 4, after #635; Groq's is on the 42 cases there were on November 19,
and #505 runs it again. Results are in `src/lib/ai/evals/results/`, and costs
are at list prices. Four of Gemini's 17 misses are tickets with no open
questions: no ticket in that run had any, against 9 of 15 the day before
(#656). It gave up on two more tickets the tools refused, one of them for a
project that doesn't exist, and wrote a ticket where a task with subtasks was
asked for. Three estimates came out a step or more too high. It ran out of
lookups for a task in the Trash and made one lookup too many for a note there,
answered a checklist note from the tasks, missed a repeating yoga class and
left a plain task's "tomorrow" out. It said it couldn't find a way to move an
event rather than that it can't, and proposed trashing one of two tasks
instead of asking which. Groq read "next week" as the wrong week, took 37
seconds on one answer, searched notes for a task, and twice sent `task_stats`
an empty or null project, which Groq refused; since #504 the tools' schemas
allow both. Groq's results file shows those two as not scored, because the
runner took the refusal for an outage; it now counts them as failed, as this
table does. The comparison and the recommended model are on #256.

## AI apps over MCP

AI apps such as Claude, ChatGPT, Codex and Cursor can read a person's workspace
over the [Model Context Protocol](https://modelcontextprotocol.io) at `/api/mcp`
(#478), and change it if the person allows that (#479), once they sign in with
OAuth 2.1 and the person clicks Allow (#477).
It's all off, a 404, unless `MCP_ENABLED` is `"true"`. The Android app signs in
the same way, with a switch of its own ([The Android app](#the-android-app)).

- **Integrations page:** `/integrations` (#480), in the sidebar's Tools, gives
  the server's address with Copy and each app's steps: a custom connector in
  Claude and ChatGPT, one terminal command in Claude Code and Codex, and
  one-click install links for Cursor and VS Code (`src/lib/mcp/connect.ts`).
  The address is `APP_BASE_URL`'s, the one tokens are bound to. While the switch
  is off, the page shows the not-found page and nothing links to it. Guests get
  the sign-up pop-up, since apps sign in to an account. Connected apps (#477)
  lists the apps connected to the account, with when each connected and was
  last used, and Disconnect, which ends its access at once.
- **Sign-in (#477):** OAuth 2.1 with PKCE (S256 only). Apps find it from the
  endpoint's 401: protected resource metadata (RFC 9728) and authorization
  server metadata (RFC 8414) under `/.well-known/`. An app's client ID is the
  address of its metadata document, fetched from public https addresses only,
  at most 5 KB in 5 seconds, and cached (`src/lib/mcp/client-metadata.ts`), or
  one it registered (RFC 7591). The consent page, `/oauth/authorize`, names the
  app and where it returns to; Allow gives it a code that works once, for five
  minutes. Refresh tokens are random, stored as hashes and replaced on every
  use; an old one coming back disconnects the app. Apps can revoke theirs
  (RFC 7009). The rules are in `src/lib/mcp/oauth.ts`, the endpoints in
  `oauth-server.ts` and the tables in `oauth-store.ts`. Every request is
  rate-limited per network. A request counts against its app only once it
  proves it comes from the app (a code with its PKCE secret, or a real refresh
  token), so nobody can use up a popular app's share by naming it. Before the
  app's limit, a refresh counts against its device, and codes and refreshes
  against their account; a request over one of those doesn't count against the
  app, so one device or account can't use up its app's share either. Allow is
  limited per account too. Guests and unconfirmed emails can't allow.

- **Tools:** the assistant's six read tools, the same registry objects with the
  same Zod schemas (`src/lib/ai/tools`), plus `get_task`, one task with its
  description and links, and the branch name and the line ("Fixes AM-142") that
  tie a pull request to it. Each is annotated `readOnlyHint: true`.
  `src/lib/mcp/tools.ts` only adapts them to the SDK.
- **Write tools (#479):** `create_tasks` (1 to 25, each with an optional
  `sourceUrl`), `update_task`, `complete_task`, `comment_on_task`,
  `create_event`, `update_event` (repeats included), `create_note`,
  `append_to_note`, `create_project`, and `delete_task`, `delete_event` and
  `delete_note`, which move the item to the Trash. They're in the registry too
  (`src/lib/ai/tools/change-tools.ts`, access `"write"`), need the `write`
  scope (without it the SDK answers 403 `insufficient_scope`), and are annotated
  `readOnlyHint: false` and `destructiveHint` (true only for the deletes), with
  `idempotentHint` where repeating a call changes nothing more. Each call plans
  and applies its change at once, the app's approval prompt being the person's
  confirmation: it names items by id or exact title only, refuses before
  writing anything when that isn't clear, and makes the change through the
  shared write functions in one transaction (`src/lib/mcp/writes-server.ts`),
  as the person via the app's name, which Activity and the task's history show
  ("via Claude", `TaskEvent.via`). A task's `sourceUrl` goes in `TaskLink`; a
  second task for the same address in the same place is skipped, even from two
  calls at once (an advisory lock per address). The in-app assistant never gets
  these tools: it only proposes.
- **Transport:** stateless Streamable HTTP through Vercel's `mcp-handler`:
  MCP 2026-07-28 (`server/discover`), and the 2025 `initialize` handshake for
  older apps. No sessions and no polling.
- **Tokens:** signed with HMAC-SHA256 and `MCP_TOKEN_SECRET` by Node's `crypto`
  (`src/lib/mcp/access-token.ts`), valid for an hour and only at this endpoint
  (RFC 8707). Checking one needs no database, so connecting and listing the
  tools never wake Neon. Without a valid token the answer is 401 with a
  `WWW-Authenticate` challenge naming the protected resource metadata
  (RFC 9728) and both scopes, `read write`, never a redirect. Apps such as
  VS Code ask for exactly the scopes a 401 names, so it names both and the
  person chooses on the consent page; tokens still need only `read` (#483).
- **Grants:** each tool call checks that the token's grant (`McpGrant`) still
  stands and holds the token's scopes, so Disconnect works at the next call.
  Guests and accounts with an unconfirmed email get nothing.
- **Time zone:** apps send no cookie, so the browser's `tz` cookie is saved on
  the account (`User.timeZone`) when it changes, and the tools use it for
  "today", or UTC.
- **Answers:** JSON with `note`, `data` and `links`. Stored content is marked as
  data, never instructions, and every link opens the item in AI Multi.
- **Usage log:** `McpToolCall` keeps the app, tool, outcome, duration and time,
  never the arguments or the answer, for 30 days.

The unit tests run the SDK's own client against the handler in process
(`src/lib/mcp/*.test.ts`), and sign-in's endpoints against tables kept in
memory. `tests/e2e/mcp.spec.ts` runs the client against the server with a token
it mints, and `tests/e2e/oauth.spec.ts` signs in with the SDK's OAuth client,
clicking Allow in the browser. No test calls an AI.

### Real AI apps

Checked by hand on November 27 and 28, 2026 (#483), against a local production
build (`next build`, then `next start` with `MCP_ENABLED="true"`) and a new
account with a confirmed email. The requests were "Create an AI Multi task: we
need a dark and light mode", "What's on my AI Multi calendar this week?", "Add
a design review on Friday at 3 PM" and "Save these meeting notes as a note".

| App | Signs in with | Checked | Result |
| --- | --- | --- | --- |
| Claude Code 2.1.252 | Its metadata document, back to `localhost` | `claude mcp login`, the tool list, two token refreshes, the requests as one conversation, and the Integrations page's three examples, each in a new session | Connects with read and write, lists the 19 tools and refreshes. Every request and example went to AI Multi's tools and worked: the task, whose history says "via Claude Code", the week's two events, the design review on Friday, December 4 at 3 PM, and the note. Asked on a Saturday for the tasks due this week, it gave the next 7 days (#595). |
| Codex 0.150.1 | Its metadata document, back to `127.0.0.1` | `codex mcp login`, the requests as one conversation, Disconnect, a token refresh | The calendar, the design review (Friday, December 4 at 3 PM) and the note worked, and the task's history says "via Codex". It took "an AI Multi task" for a coding job, while "Add a task in AI Multi: …" made the task (#578). After Disconnect its next call was refused, and it connected again. |
| VS Code 1.142 | Its metadata document, back to `127.0.0.1:33418` | Starting the server from a workspace's `.vscode/mcp.json` in a new profile: its Allow dialog, the consent page and the tool list | It asks for exactly the scopes a 401 names, which kept it read-only until the 401 named both. Now it asks for `read write offline_access`, so the consent page offers to write, and after Allow it lists the 19 tools. Copilot's requests weren't run: they need a GitHub account with Copilot. |
| Cursor 3.33.23 | Registration, back to `http://localhost:8787/callback` | On production on December 7, 2026: the server added to `~/.cursor/mcp.json`, sign-in from its chat, the tool list and the calendar request | Before sign-in its chat gets one tool, `mcp_auth`, which opens AI Multi's consent page. After Allow it lists the 19 tools, and "What's on my AI Multi calendar this week?" went to `list_events` and answered. Add to Cursor didn't reach Cursor from the browser on the first try, so the server went into `mcp.json` by hand. The three write requests weren't run. Cursor became Grok Build on November 30, but this version still calls itself Cursor and opens `cursor://` links. |
| opencode 2.2.6 | Its metadata document, back to `127.0.0.1` | `opencode mcp auth` | Connected read-only, with no choice on the consent page, until the 401 named both scopes; then it asked to write and the person could choose. |
| Claude, ChatGPT | Their own servers | Nothing yet | They can't reach a local build or a protected preview, so they're checked on production once `MCP_ENABLED` is on there. |

Claude Code, Codex, opencode and VS Code signed in with a Client ID Metadata
Document, and none registered. Each document is under 1 KB:
`https://claude.ai/oauth/claude-code-client-metadata`,
`https://chatgpt.com/oauth/codex/<install>/client.json`,
`https://opencode.ai/oauth/opencode/client.json` and
`https://vscode.dev/oauth/client-metadata.json`.

Claude Code finds AI Multi's tools without being told to. Version 2.1.252 names
every connected server's tools to its model and loads the one it needs through
its tool search, so in a new session "What's due this week?" and "What's on my
calendar tomorrow?" went to AI Multi's tools, as each of the Integrations page's
examples did. On November 28 its runs used `claude -p` with Sonnet 5, its own
tools on and only AI Multi's allowed, against an account set up like Codex's
below.

Codex needs the request to name AI Multi (#578). Codex 0.150.1 doesn't tell its
model which MCP servers are connected: the model finds their tools only
by searching its tool list for words in the request, and otherwise tries its
computer-use tool or suggests a plugin to install. So in a new session, "What's
due this week?" got "I don't have access to your calendar or task list". On
November 28 each request below had a new session (`codex exec`, `gpt-5.6-terra`,
read-only), against an account with tasks due that day, the next day and the
next week, an event the next day and a goal for the week:

| Request | Used AI Multi's tools |
| --- | --- |
| "Which tasks are due this week in AI Multi?", the Integrations page's first example | 3 of 3 |
| "What's due this week in AI Multi?" | 0 of 2: it looked for a course site |
| "What's on my AI Multi calendar tomorrow?", the second example | 1 of 3 |
| "Which events are on my calendar tomorrow in AI Multi?" | 0 of 1 |
| "How am I doing on this week's goals in AI Multi?", the third example, and three other wordings of it | 0 of 5 |
| "Which projects in AI Multi are at risk?" | 1 of 2 |
| "Use the ai-multi MCP server:" before the tasks, calendar or goals question, as Codex's own examples on the Integrations page do | 8 of 8 |

## The Android app

The Android app, [AI Multi for Android](https://github.com/SamuelPinoP/Multi), signs in with
the same OAuth 2.1 server and consent page as AI apps (#687), syncs through
its own API under `/api/mobile` (#688), and uses the website's own API for what
it keeps no copy of (#786). It has a switch of its own,
`MOBILE_APP_ENABLED`, so it can be on while MCP stays off; with it off, its
sign-in and API answer 404, the API's with no body, which the app reads as "this
AI Multi doesn't sync", "has no assistant" and "has no chats for the app".

- **Which app it is:** the app registers (RFC 7591) with addresses of its own
  scheme only, its application ID (`io.github.samuelpinop.aimulti:/oauth2redirect`,
  `MOBILE_APP_IDS` in `src/lib/mobile/app.ts`). Debug builds keep
  `com.example.multi`, every build's ID before SamuelPinoP/Multi#745, until the
  app is on Google Play, and then add `.debug` to the ID.
  Sign-in treats such an app as the Android app, names it "AI Multi for Android"
  on the consent page and in Connected apps whatever name it registered with,
  and says what it can do: see the person's work, such as tasks, projects,
  notes, events, goals, chats and attached files, and keep a copy on the phone,
  and, if the person allows, change it, send messages, and invite and remove
  people. A registration that mixes its addresses with others is refused, and
  each kind of app gets 404 while its own switch is off.
- **Tokens:** bound to `/api/mobile` (RFC 8707), signed with the same
  `MCP_TOKEN_SECRET`. They also open the website's routes listed under "The
  website's own API" below. They get 401 at `/api/mcp`, and AI apps' tokens get
  401 everywhere but there.
- **Who is signed in** (#760): the three token answers to the app (the token
  endpoint's, for a code and for a refresh token, and Google sign-in's below)
  also have `email` and `name`, so it can show whose account it is. They are
  the account's address, and the name the website shows for the person: theirs,
  or the username without one, or the address without either
  (`src/lib/account-name.ts`). Each answer has them as they are then, so a
  change reaches the phone with its next refresh. AI apps' answers have
  neither, and no log does.
- **Continue with Google** (#725): the app can also sign in in one tap with
  Android's own account sheet (Credential Manager), with no browser and no
  Allow step. The contract is SamuelPinoP/Multi#850's; the code is in
  `src/lib/mobile/google-sign-in.ts`.
  - The sign-in metadata (`/.well-known/oauth-authorization-server`) has a
    `google_sign_in` object only while it's on: `server_client_id` (the
    client the app asks Google for an ID token for, `GOOGLE_CLIENT_ID`), and
    the `nonce_endpoint` and `token_endpoint` below. It's on once
    `MOBILE_APP_ENABLED`, Google sign-in and `GOOGLE_ANDROID_CLIENT_IDS` (the
    app's Android clients in the same Google Cloud project, one per build) are
    all set; until then both endpoints answer 404.
  - `POST /api/mobile/google/nonce` answers `{"nonce", "expires_in": 300}`: a
    random value for one sign-in, kept as its SHA-256 (`GoogleSignInNonce`).
  - The app registers as it does for the browser sign-in, asks Google for an ID
    token with that nonce, and posts a form to `POST /api/mobile/google` with
    `client_id`, `id_token` and `scope` (`read write offline_access`). The
    token's RS256 signature is checked against Google's keys, kept as long as
    Google's `Cache-Control` allows (`src/lib/google-id-token.ts`), then its
    claims as web sign-in checks them (`checkIdToken`), then that Google gave
    it to the app (its `azp` is one of `GOOGLE_ANDROID_CLIENT_IDS`), and the
    nonce is used up. The account is found, linked or made as web sign-in
    does it (`planGoogleSignIn`), and the answer is the token endpoint's, in
    the grant the consent page would join: refreshing works unchanged.
  - Refusals are 400 with an OAuth `error` and words the app can show:
    `invalid_grant` (not a valid Google token: signature, audience, issuer,
    expired), `unauthorized_client` (Google gave it to another app),
    `invalid_nonce` (unknown, expired or used), `unverified_email`,
    `account_exists` (an account has the address and Google doesn't vouch for
    it: sign in with the password), `signup_disabled`; a client that isn't
    the app's own registration gets 401 `invalid_client`, too many tries 429
    with `Retry-After` (counted per network as logging in is, then per
    account as Allow is), and Google's keys out of reach 503.
  - **Create account:** the app's consent link may add `prompt=create`
    (OpenID Connect), which sends someone signed out to sign-up instead of
    log-in, and back to the consent page afterwards.
- **Connected apps:** a grant keeps the name it was made under, so a phone
  connected before SamuelPinoP/Multi#745 shows as "Multi for Android", still
  as the app.
- **Disconnect:** every request with the app's token checks the grant
  (`src/lib/mobile/access.ts`), so after Disconnect on Connected apps the phone
  gets 401 on its next request, its refresh gets `invalid_grant`, and it signs
  out.
- **The emulator** opens the computer's dev server at `10.0.2.2:3000`, which
  `allowedDevOrigins` in `next.config.ts` lets load its scripts. Logging in and
  continuing as a guest redirect to the address the browser used.
- **Sync** (#688): one request, `POST /api/mobile/sync`, sends the phone's
  changes (at most 100) and reads the next page (at most 500 items, about 1 MB)
  of what changed since the phone's cursor: projects, labels, tasks, notes and
  events the person can see, the trash included. The contract is the app's (its
  `ARCHITECTURE.md`, "The API"). The rules are in `src/lib/mobile/sync-core.ts`,
  the database's part in `sync-server.ts`.
  - **Subtasks and assignees** (#742) go only to an app that says in each
    request that it knows them, with `"knows": ["subtasks", "assignees"]`. It
    gets subtasks as tasks with a `parentId`, each task's `assigneeId`, and each
    project's `members`: an ID and a name, never an email address. The answer has
    `knows` too, with the ones AI Multi knows, and the app sends nothing of the
    others (#754). An app that says nothing gets exactly what it got before, so
    the versions people have keep working. A cursor goes with what the app knew
    when it got it, so after an update the phone reads everything again. So does
    a phone that got assignees before the answer had `knows`, but it first gets
    those tasks with nobody assigned: it had left the assignees off them, and
    would un-assign them here with its next change.
  - **The rest of a task** (#787) goes to an app that names `"taskDetails"` too:
    - `number`: 142 in AM-142. AI Multi gives it, so a task made offline gets
      its number in the answer to its first sync.
    - `recurrence`: `NONE`, `DAILY`, `WEEKLY`, `BIWEEKLY` or `MONTHLY`.
    - `sectionId`: a section of the task's project. A task that moves to another
      project leaves it, unless the same change names a section there. Subtasks
      are always in their parent's.
    - `blockedBy`: the IDs of the tasks it waits for, those in the trash too. A
      change that would have tasks wait for each other in a circle is `refused`,
      with the web's words.
    - `goalId`: the person's own goal. Goals are personal, so someone else's on a
      shared task doesn't show on the phone and stays on the task, as does a
      blocker the person can't open.
    - `noteId`: the note it was made from. Only a new task can name one, and goes
      in the note's project when it names no project itself.

    Every app gets `createdAt` and `completedAt`. A value AI Multi can't use, such
    as a section deleted since, leaves the field as it was, and the answer says
    how that is. Finishing a repeating task does what it does on the web: it's
    done at the phone's time, once, also when the change is sent twice, and keeps
    its repeat. Neither makes a next one (#435).
  - An item's `version` is a hash of what the phone sees of it, so a change made
    any way, a cascade too, changes it. A change is saved only on the version it
    was made to, or answered `conflict` with the item, so a request sent twice
    makes nothing twice. A new item takes the phone's UUID as its ID.
  - A task, note or event deleted for good here while the phone changed it comes
    back as a new item, under the ID it had (#750). When AI Multi made that ID,
    it's accepted only from the person whose item it was, or someone who can open
    the project it was in, by the item's last `SyncRecord` (below). Anyone else
    gets the same refusal whether the item is there or not, so an ID never says
    what became of someone else's item. Such an item stays on the phone if it was
    deleted before the oldest of those records, or with its owner's account.
  - What a row's `updatedAt` can't show (an item deleted for good, moved out of a
    project or given other labels, a task whose assignee was removed from its
    project, other tasks that block it, a section, goal or note of it deleted for
    good, a file deleted with the account that attached it, someone joining or
    leaving a project, a new name among its members) the database's triggers
    record in `SyncRecord`, kept 90 days. A cursor reads the last 30 seconds again,
    for changes still being saved, so an item can come twice but never goes
    missing. When what the person can open changes, or the cursor is older than 90
    days, the answer is 410 and the phone reads everything again.
  - Members change a shared project's priority and its tasks; only its owner
    renames or deletes it. Subtasks and assignees pass the web's checks: a parent
    that isn't a subtask itself, an assignee from the task's project. A change AI
    Multi can't have, such as a new title for a task that follows a GitHub issue,
    is answered `refused`, with the reason for the person to read. Someone given a
    task on a phone hears of it in their inbox.
  - Changes from the phone show in a task's history,
    named "via AI Multi for Android", but not in Activity, so a first upload of
    hundreds of items doesn't flood it.
  - Rate limits per person: 120 requests in 10 minutes and 1,000 a day.
- **Files on tasks and notes** (#748) reach a phone as they reach a browser: see
  "Attachments" below. The contract is #748's.
  - An app that names `"attachments"` in `knows` gets each task's and note's
    `attachments`: ID, name, type, size, SHA-256, and the preview in base64. The
    phone only reads them there. Each answer also has `files`, the files' version
    for this phone, which says when to check in.
  - The phone attaches (`POST /api/mobile/attachments`), deletes (`DELETE
    /api/mobile/attachments/{id}`), checks in (`POST
    /api/mobile/attachments/device`) and asks which files only it has (`GET`, the
    same address, before it's disconnected) as a browser does, with its token in
    place of the session. Who gets a file, the types and sizes, the room in R2, the
    rate limits and the answers are the same. Attaching and deleting need a token
    that may make changes. The files go straight between the phone and R2.
  - A note or task made on the phone syncs first, then its files are attached.
    One that comes back as a new item (#750) has none.
  - The items answered with `conflict` come without previews once they take as much
    as a page, so that an answer always fits in what Vercel sends (4.5 MB).
- **A note's recordings** (#783) are files on it that also say how long they are
  and what became of their words. The words themselves are the note's text. The
  website's requests and answers (`/api/attachments`, `/api/notes`) have the same
  fields as the app's:
  - `recordingSeconds`: how long the recording is, in whole seconds.
  - `recordingWords`: `PENDING` when its words aren't written yet, `NONE_HEARD`
    when a device listened and heard none, or `WRITTEN` when they're in the
    note's text.
  - `createdAt`: when it was made. For any other file, that's when it was
    attached, and the two fields above are null. A note's files come in this
    order, so its recordings do in the order they were made.
  - The phone gets them on every file once it names `"recordings"` in `knows`,
    next to `"attachments"`. An app that doesn't gets a recording as a file like
    any other, and exactly the answers it got before.
  - The phone attaches a recording as it does a file, with these three fields
    too, once the answer's `knows` has `"recordings"`. It goes on a note, as
    `.m4a`, `.mp4`, `.webm` or `.ogg`, which is what phones and browsers record,
    and up to 10 MB. AI Multi keeps the phone's `createdAt` unless it's in the
    future, so recordings that waited for a connection keep their order.
  - A device that writes the words later, or hears none, saves the note's text
    first and then says so: `PATCH /api/mobile/attachments/{id}` (or
    `/api/attachments/{id}`) with `{ "recordingWords": "WRITTEN" }`. It gets
    `{ attachment }`, as AI Multi has it now. The state only moves on, from
    `PENDING` to `NONE_HEARD` to `WRITTEN`, so a request that comes late or twice
    changes nothing. A device looks at it before it adds words, since another one
    may have written them.
- **Push messages** (#689): after a change, the phones of the people it
  concerns hear that something changed, through Firebase Cloud Messaging, and
  sync. The contract is the app's (its `ARCHITECTURE.md`, "Push messages").
  It's on while `FIREBASE_SERVICE_ACCOUNT` holds the key file of a service
  account of the app's Firebase project; without it, sync answers `push:
  false` and keeps no address, and phones sync at their other moments.
  - The phone sends its Firebase installation ID as `push` with every sync,
    and the answer's `push` says whether AI Multi sends messages there. The
    address stays with the phone's connection (`PhonePush`) in place of the
    one before, and moves from any other connection that had it. Disconnect
    forgets it, and so does Firebase answering `UNREGISTERED`. Backups leave
    it out: each phone sends it again with its next sync.
  - `notifyLive` (see "Live updates") tells the phones too, after the
    response: those of everyone its scope names, the person's own included,
    but never the phone that made the change. So a route names the person
    whose item changed even when nobody else sees it, and a unit test checks
    that every route that changes what phones sync calls it. A change phones
    don't sync, such as a comment, sends a message too; that sync finds
    nothing. News of attached files, such as one that waits or that someone
    needs, goes only to phones that keep files (`phones: "that keep files"`).
  - The message is data only, the same every time: `{"type": "changed"}`,
    collapse key `changed`, never a notification or what changed. A phone
    told in the last 30 seconds (`PHONE_PUSH_WINDOW_MS`) gets one more at
    the end of that half minute for every change in between: the first such
    change's request waits for it after its response (routes that may wait
    allow 60 seconds), and the database's clock decides, so two requests at
    once send one message. If that function stops first, the next change
    sends it.
  - Firebase's HTTP v1 API is called directly (`src/lib/mobile/fcm.ts`): a
    token for the service account's signed request, kept for its hour, and one
    request per phone. The rules are in `src/lib/mobile/push-core.ts`, the
    database's part in `push-server.ts`. e2e tests use a stand-in on the E2E
    port + 1003 (`tests/e2e/fcm-stub.ts`) and a key made for each run
    (`scripts/e2e-firebase.mjs`).
- **Project chats** (#746), under `/api/mobile/chats`: every request, answer and
  refusal is in #746's body, which the app is built against
  (SamuelPinoP/Multi#858, SamuelPinoP/Multi#859). The rules are in
  `src/lib/mobile/chat-core.ts`, the database's part in `chat-server.ts`, and
  the files' in `chat-files.ts`. The list and the unread counts are the
  website's (`src/lib/chats-data.ts`), and what someone sends, edits or deletes
  goes through the same functions (`src/lib/project-chat-writes.ts`), so
  mentions, Activity, unread counts and open pages work as for a message from
  the website.
  - The phone keeps a copy of each chat it opens. It gets the newest 50
    messages, older ones 50 at a time, and after that only what changed since
    its cursor: new, edited, pinned and deleted messages. It never polls: it
    asks when the person opens a chat, and when a push message comes for the
    one on the screen.
  - The database's triggers write what changes in a chat to `ProjectChatChange`,
    whichever code or cascade does it, kept 90 days. Each change waits for the
    one before it in its chat to be saved, so the rows appear in the order of
    their IDs and a cursor can be the last ID the phone saw. After more than 200
    changes, or 90 days, the phone starts again from the newest messages.
  - The phone makes the message's ID (a UUID), so a message sent again after a
    lost answer is there once. A deleted one doesn't come back: its ID is still
    in `ProjectChatChange`.
  - **Files** go straight between the phone and R2, with links signed for one
    file and 10 minutes, so no bytes pass through a function and the app's token
    stays with AI Multi. The types, the sizes and the storage caps are the
    website's, but every kind of file goes to the bucket. The message has to come
    within an hour of asking for the links. Without a bucket, as in development
    and the e2e tests, the links lead to AI Multi (`/api/mobile/chat-files`),
    which answers as the bucket would.
  - **Push messages:** a new message, from a phone or the website, sends one to
    each phone of the project's other people at once: `{"type": "chat",
    "projectId": "…"}`, never the text or who wrote it, with high priority and
    no collapse key, since each message gets a notification (Firebase slows
    messages with a collapse key down to one every 3 minutes after the first
    20). An edit, a pin or a delete sends none, and a chat never makes phones
    sync.
  - Rate limits per person: 300 requests in 10 minutes and 3,000 a day, and for
    upload links the website's 60 in 10 minutes, shared with it.
- **The assistant** (#715): the web's chat, under `/api/mobile/agent`: `POST
  chat` (`message`, `chatId` and the phone's `timeZone`, which decides what
  "today" is), `GET chats`, `GET`, `POST` (rename) and `DELETE chats/{id}`,
  `POST notice`, and `POST proposals/{id}/apply` and `cancel`. The contract
  is the app's (its `ARCHITECTURE.md`, "The assistant's API"). They run the
  web's handlers (`src/lib/ai/agent-api.ts`) with the token's person in place
  of the session, so the chats, the notice and the daily allowance are the
  person's on both, and the answer's lines are the web's.
  - A time zone that isn't one gets 400. Until the person agrees to the notice,
    a question gets 403 with the notice (`version`, `title`, `paragraphs`,
    `privacyUrl`), on the web too, and agreeing to another version gets 409
    with today's.
  - Apply needs a token that may make changes, or it gets 403 with words for
    the person; the rest needs one that may read. What Apply makes reaches the
    phone by sync.
  - When the phone drops the connection, the answer stops and nothing is
    stored, as on the web.
  - A message costs the server about 10 to 20 ms of CPU, measured with the fake
    model on a local production build: the model's wait is the rest.
- **The website's own API** (#786): with its token, the app also uses these
  routes of the website's, where the same code answers both, so a feature that
  the website has needs no second version for the phone. The app keeps no copy of
  what they answer, so these features need a connection. `{id}` and the like
  stand for an ID.
  - **A task's comments and history:** `GET /api/tasks/{id}/activity`,
    `POST /api/tasks/{id}/comments`,
    `PATCH, DELETE /api/tasks/{id}/comments/{commentId}`.
  - **What blocks a task:** `POST /api/tasks/{id}/dependencies`,
    `DELETE /api/tasks/{id}/dependencies/{blockedById}`. The sync has what does
    (#787), and so does `GET /api/tasks/{id}`, with the task's links to GitHub.
  - **Several tasks at once:** `PATCH, DELETE /api/tasks/bulk`.
  - **An estimate:** `POST /api/tasks/{id}/estimate`.
  - **A project's sections:** `POST, PATCH /api/projects/{id}/sections`,
    `PATCH, DELETE /api/projects/{id}/sections/{sectionId}`.
  - **GitHub:** `GET, PUT, PATCH, DELETE /api/projects/{id}/github`,
    `POST /api/projects/{id}/github/sync`,
    `GET, POST, PATCH, DELETE /api/projects/{id}/github/import`,
    `POST, DELETE /api/projects/{id}/github/checks/{runId}`,
    `POST /api/tasks/{id}/github-issue`, `POST /api/tasks/{id}/links`,
    `DELETE /api/tasks/{id}/links/{linkId}`. Connecting a repository isn't among
    them: it leads through GitHub's own pages and back in one browser.
  - **A project's people and invitations:**
    `GET, POST /api/projects/{id}/invitations`,
    `GET /api/projects/{id}/people`, `POST /api/projects/{id}/members`,
    `PATCH, DELETE /api/projects/{id}/members/{memberId}`,
    `GET /api/project-invitations`,
    `PATCH /api/project-invitations/{invitationId}`.
  - **Direct chats:** `GET, POST /api/direct-chats/{userId}/comments`,
    `PATCH, DELETE /api/direct-chats/{userId}/comments/{commentId}`,
    `POST /api/direct-chats/{userId}/chat-read`, and `POST /api/chats/read`,
    which marks every chat as read.
  - **Pinning a message in a project's chat:**
    `PATCH /api/projects/{id}/comments/{commentId}`. For the rest of those
    chats the app has an API of its own (#746).
  - **Notifications:** `GET /api/notifications`, `POST /api/notifications/read`.
  - **Goals:** `GET, POST /api/goals`, `PATCH, DELETE /api/goals/{id}`,
    `POST /api/goals/{id}/tasks`, `DELETE /api/goals/{id}/tasks/{taskId}`,
    `POST /api/goals/carry-forward`.
  - **Tree pages:** `GET, POST /api/tree-pages`,
    `PATCH, DELETE /api/tree-pages/{pageId}`,
    `POST /api/tree-pages/{pageId}/nodes`,
    `PATCH, DELETE /api/tree-pages/{pageId}/nodes/{nodeId}`.
  - **The Trash:** `GET, PATCH, DELETE /api/trash`.
  - **A new task's draft** in the assistant's proposal:
    `PATCH /api/agent/proposals/{id}/draft`.
  - **The account page:** the calendar link, `GET, POST, DELETE
    /api/calendar-feed`; feedback, `POST /api/feedback`; and logging out of
    every browser, `DELETE /api/account/sessions`.
  - **Every other route is closed to the app,** a new one too, and answers its
    token 401. The list is `APP_ROUTES` in
    `src/lib/mobile/website-api-core.ts`, and `openToApp` opens a route's
    handlers; unit tests hold both and this list together. Passwords, sign-in,
    connected apps, billing and scheduled jobs are never on it.
  - **The checks** are those of the app's own API: 401 for a token that's broken,
    expired or an AI app's, or whose phone was disconnected, also when the
    request has a cookie that works; 403, with words for the person, when the
    token may only read and the request isn't a `GET`; and 404 without a body
    while `MOBILE_APP_ENABLED` is off. Otherwise the answer is the website's,
    with `Cache-Control: no-store`.
  - **What the app changes** reaches the same open pages and phones as a change
    from the website, and the person's own open pages too. Activity and a task's
    history name it "via AI Multi for Android".
  - **"Today"** is the day in the time zone saved with the account, from the
    browser the person used last (UTC before that), as the app sends no cookie.

## Attachments

Photos, videos and other files go on notes and tasks (#743): picked, dropped, or
pasted anywhere on the page. A file reaches every device of everyone who can see
the note or task before they open it, and stays on those devices. The cloud only
passes it on.

1. **Adding.** The device keeps the file in its own storage, works out its
   SHA-256 and a preview of a few KB, and tells AI Multi
   (`POST /api/attachments`). If another device needs the file, the answer has a
   link to upload it straight to the R2 bucket, signed for that one file and a
   few minutes, so the bytes never pass through Vercel.
2. **Arriving.** Every other device downloads it the same way, and keeps it only
   if its SHA-256 matches. Where AI Multi is open, that's within seconds when the
   project is shared or the file comes from the person's own phone (see "Live
   updates" below). Otherwise it's the next time AI Multi is opened there. The
   Android app hears of it by push message. A phone leaves videos for Wi-Fi, or
   for a tap.
3. **Leaving the cloud.** A file is deleted from R2 as soon as every device has
   it. After 7 days it goes anyway: the daily cleanup deletes it, and a lifecycle
   rule on the bucket ([how to add it](docs/aws-s3-storage.md#attached-files-on-their-way))
   deletes whatever a bug leaves behind.
4. **Later.** A device that needs a file R2 no longer has, such as a new
   member's, asks for it when the note or task is opened there, and a device that
   has it sends it again the same way: one of the person's own first, then the
   other members'. Until then the preview shows, with "Waiting for a device that
   has this file". When no device has it any more, it says so.

**Who gets a file:** a project's owner and members, or only its own person when
the note or task is in no project. Everyone who can edit the note or task can add
files to it and delete them; guests can't add any. Someone who leaves a project
gets no more links to its files, and their devices delete their copies the next
time they check in. **Delete** deletes an attachment from every device; **Remove
from this device** deletes one copy, and asks first when it's the last.

**A device** is a browser that's signed in: a `Device` goes with its `Session`.
Logging out deletes its files, and warns first when some are nowhere else yet. A
session that ends by itself leaves them there for when its person logs in again.
Browsers can clear a site's storage on their own (Safari does after 7 days of
browsing without a visit, unless AI Multi is installed), so a device says each
time which files it really has, and one it lost comes again when it's opened. A
phone with the Android app is one too (#748), with the app's connection
(`McpGrant`) in place of a session, from its first check-in until it's
disconnected. A version of the app that keeps no files never checks in, so nothing
waits for its phone.

**The check-in,** `POST /api/attachments/device`, is all a device asks to keep its
files right: it says which files it has and what it sent, wants, removed or
couldn't use, and is told what to download, send and delete (`CheckIn` and
`CheckInAnswer` in `src/lib/attachments/core.ts`). Every step can be repeated, so a
lost answer or a closed tab is made good by the next check-in. A browser checks in
when the files' version, which comes with the sidebar's counts, isn't the one its
last check-in answered, so a page with nothing new asks nothing. A phone does the
same with the version its sync brings, through the app's own routes
(`/api/mobile/attachments`), and `src/lib/attachments/api.ts` answers both.

**Limits:** the project chat's types and sizes (videos up to 100 MB, other files
up to 10 MB), and 20 files on a note or task. What waits in R2 counts toward the
8 GB that chat files share (`PROJECT_CHAT_S3_QUOTA_BYTES`), and each person can
have 500 MB waiting at once (`PROJECT_CHAT_USER_QUOTA_BYTES`), apart from their
chat files. When there's no room, a file stays on the device that added it, which
sends it once there is. A note's recording is sound, in the formats and with the
fields that "The Android app" above lists under "A note's recordings", and up to
10 MB whatever its extension.

**On something else,** such as a comment or an event, attachments use these same
parts: `src/lib/attachments/items.ts` lists what a new kind of item needs, and
`<Attachments>` (`src/components/attachments/attachments.tsx`) brings the rest.

Without a bucket, as in development and the e2e tests, files wait in a temporary
folder that the app serves itself, through links signed for one file, like the
bucket's. On a Vercel preview with its own database they have nowhere to wait, so
they stay on the device that added them.

## Speaking to type

**Speak to type**, the microphone in a note's tools and beside a new task's
description, writes what the person says where the cursor is (#796), as in the
Android app. A panel shows the words as they come, and they go in the text once
the person taps again, presses Esc, pauses or leaves the page. What was written
before stays, and Undo takes back one dictation at a time. A phone's keyboard
stays as it was, up or down. No sound is kept: a voice note (below) is for that.

The browser turns the speech into text, as it does for the AI, so one that can't,
such as Firefox on Android, doesn't show the microphone. What goes in is what the
browser heard, with a space where one is needed and a capital where a sentence
starts.

## Voice notes

**Voice note**, in a note's tools and in the panel that listens for the AI, opens
the recording page (#784), which the Android app has too: the time, how loud the
person speaks and their words as they say them, with **Discard**, **Stop and save**
and **Pause**. The note then has a player over its text: play and pause, a line to
drag, the speed, and a menu to share, save or delete the sound. The words are the
note's text, so they can be corrected, searched and turned into tasks, and changing
them never changes the sound. A note can have several recordings. From the second
one on, their words go at the end of the text, under a line such as "Recording 2,
3:15 PM".

**The words** come from the browser's own speech recognition, as they do for the AI,
or are written from the sound on the device. Both cost nothing and have no limit. What
a browser can do decides what the page offers:

| Browser | A voice note has |
| --- | --- |
| Chrome and Edge on a computer | The sound and its words, which show while the person speaks |
| Safari, Firefox, and the browsers of phones and tablets | The sound and its words, which are written when the recording stops |
| One of those that can't write them from the sound, or was told **Not now** | The sound or the words. The page asks before it records, and remembers the answer. Without speech recognition, as in Firefox on Android, only the sound |

When speech recognition stops, for example because it needs a connection, the
recording goes on and the note says that its words couldn't be written.

**Words from the sound** (#802) are written by a speech model that runs in the browser:
OpenAI's Whisper in its base size, with
[Transformers.js](https://github.com/huggingface/transformers.js). No service gets the
recording, so there's no key, no account and no daily limit.

- The model comes once, about 85 MB with what runs it. The note asks under the player
  first: **Download now**, **Not now**, or **Wait for Wi-Fi** while a browser that can
  tell is on something else. The browser gets it from Hugging Face and keeps it, so
  after that it works without a connection. A download that stops keeps the files that
  were whole, and goes on with **Try again** or on the next page.
- A recording without words, such as one that the phone app made, has **Write the
  words** under its player in any browser that has the sound and can write them.
- Nothing is lost when the page closes in the middle: the next page of AI Multi goes on
  from there. If the text changed meanwhile, the words go at its end.
- The words are in the browser's language. Silence and noise give "No words heard".
- It takes about 600 MB of memory while it writes, so a browser that says the device has
  less than 2 GB doesn't offer it. Neither does one without WebAssembly's SIMD
  instructions, such as Safari before 16.4, or one where it failed twice in a row, until
  its next version.

**Saving.** The browser keeps the sound before anything else happens. Then the note
opens, its last words join it, and once AI Multi has the text the sound follows as an
attachment. So nothing is lost without a connection or when the tab closes: the
recording plays in that browser meanwhile, and goes from any page of AI Multi that's
open there with a connection. It follows the rules of attachments (above), so guests
can't make one, and it can be 10 MB, which is about 40 minutes.

**The file** is WebM with Opus sound wherever the browser records that. Only Safari
before 18.4 doesn't, and makes an MP4. A browser writes a WebM as it goes, without its
length and without an index, so some players can't show how long it is or move through
it. `src/lib/voice-notes/webm.ts` adds both before the file is kept. A file that it can't
make out is kept as the browser wrote it.

## Project chat attachment storage

Route uploads with `PROJECT_CHAT_DEFAULT_STORAGE_PROVIDER` and
`PROJECT_CHAT_VIDEO_STORAGE_PROVIDER`. For production, ordinary files can use
`vercel-blob` while validated video extensions use private `aws-s3`; local/local
is the normal development configuration. Each attachment records its provider
and key, so later configuration changes do not change where it is read or deleted.

The deprecated `PROJECT_CHAT_STORAGE_PROVIDER` remains a fallback. An explicit
default or video variable wins for its category; otherwise the legacy value is
used, then the video provider falls back to the resolved default, then local is
the final development default.

- `local` writes to `public/uploads/project-chat` and is intended only for local development.
- `vercel-blob` uses `BLOB_READ_WRITE_TOKEN` and optional `PROJECT_CHAT_BLOB_PREFIX`.
- `aws-s3` uses a private S3 bucket. AWS configuration is required only when one routing target selects S3; static access keys remain optional because the SDK default credential provider chain supports IAM roles.

Files stored with `aws-s3` count against a storage cap: 8 GB in total
(`PROJECT_CHAT_S3_QUOTA_BYTES`) and 500 MB per user
(`PROJECT_CHAT_USER_QUOTA_BYTES`). Uploads that would pass either limit are
refused with HTTP 413, and guests can't upload unless
`PROJECT_CHAT_GUEST_UPLOADS_ENABLED="true"`.

When videos route to S3, the browser uploads them directly with a short-lived presigned PUT URL so large video bodies do not pass through a Vercel Function. S3 downloads are authorized by the existing application route before it creates a short-lived presigned GET URL (10 minutes by default). An expiring URL limits the time a copied link can access the private object; it is not a permanent public URL. See [the AWS S3 storage guide](docs/aws-s3-storage.md) for setup, security, Vercel deployment, cleanup, CORS, and cost controls.

Run storage tests with `npm run test:storage`. No test contacts AWS or needs real credentials.

To check a real bucket (AWS S3 or Cloudflare R2), run `npm run verify:storage`
with that bucket's storage variables. It uploads two tiny objects through
presigned URLs, checks that an upload of the wrong size is refused, reads one
back, checks CORS for `APP_BASE_URL`, and deletes both. Point
`DOTENV_CONFIG_PATH` at a separate env file to keep production keys out of `.env`.
- PostgreSQL database modeled with Prisma migrations
- Production deployment on Vercel with Neon PostgreSQL and server-side environment validation
- Smart Daily Planner that analyzes overdue tasks, due-today work, upcoming events, active projects, recent notes, and project follow-up signals without relying on a paid external AI service
- Dark mode and responsive UI

## Testing

```bash
npm run typecheck
npm run lint
npm run test:unit
npm run test:unit:zones
npm run test:storage
npm run test:e2e
```

`npm run test:unit:zones` runs the unit tests again with the process in
Pago Pago (UTC-11), New York, Kolkata (UTC+5:30) and Kiritimati (UTC+14), so
date code that only works in UTC fails here too. CI runs both.

`npm run test:storage` runs Node tests for project-chat attachment validation,
provider selection, S3 upload planning, provider-aware downloads/deletes,
failure cleanup, and the links attached files are sent and fetched with. These
tests mock storage behavior and do not contact AWS.

`npm run test:e2e` starts a local Next.js dev server on port `3100` by default
and runs Playwright browser tests against it. The E2E runner forces
`PROJECT_CHAT_DEFAULT_STORAGE_PROVIDER=local` and
`PROJECT_CHAT_VIDEO_STORAGE_PROVIDER=local`, so E2E attachment tests exercise
the real upload UI without using Vercel Blob or AWS S3. Set `E2E_PORT` to use a
different local port. If you already have a server running, set
`PLAYWRIGHT_BASE_URL` to test that server instead. To test the production
build, run `npm run build` and then `npm run test:e2e` with
`E2E_SERVER_MODE=start`. Running `npx playwright test` directly starts the
server from `playwright.config.ts` instead: a dev server by default, or with
`E2E_SERVER_MODE=start` a fresh `next build --webpack` followed by
`next start`. Prefer the production build locally when a machine is slow to
hydrate pages in dev, because tests that type or click right after a page loads
can otherwise act before React is ready. Both of the config's servers use
webpack, so they also work in a git worktree whose `node_modules` is a link to
another checkout, which Turbopack refuses to compile; CI builds with Turbopack,
like Vercel. When `TZ` is set, as in CI's `TZ=UTC`, the browser runs in that
time zone too, so dates a test computes match the page's dates. (Git Bash
passes `TZ=UTC` through but drops values with a slash, such as
`America/New_York`.)

### Visual regression screenshots

`npm run test:visual` takes screenshots of Home (in light and dark mode),
Tasks, Boards and the Calendar, on a desktop browser and a phone-sized one,
and compares them with the reference images in `tests/visual/__screenshots__/`
(`tests/visual/main-pages.spec.ts`, `playwright.visual.config.ts`). It starts
the server the same way as `npm run test:e2e`, so build first and set
`E2E_SERVER_MODE=start` and `TZ=UTC` like CI. Each test signs in as a new
guest and adds fixed data; due dates are only ever yesterday, today or
tomorrow, the calendar runs on a fixed clock, and what still changes between
runs (the greeting, the date, times, avatar colors) is masked.

The committed reference images are made on Linux in CI, because Windows and
macOS render fonts differently. On those systems the first run writes your
own reference images (git ignores them) and fails; later runs compare against
them, which is useful for checking your own change.

After an intended visual change, make new Linux reference images:

1. Push your branch, then run the workflow by hand:
   `gh workflow run visual.yml --ref <your-branch> -f update=true`.
2. When it finishes, delete the old Linux images (`gh run download` won't
   overwrite files) and download the new ones:
   `rm tests/visual/__screenshots__/*-linux.png`, then
   `gh run download <run-id> -n visual-screenshots -D tests/visual/__screenshots__`.
3. Look at them, commit them, and push. The next run compares against them.

### Issues and pull requests

`CONTRIBUTING.md` sums up the workflow, and `AGENTS.md` has the full rules.
Issues start from a template in `.github/ISSUE_TEMPLATE/` (bug, feature, chore
or epic). Each has acceptance criteria, one `type:`, `area:` and `priority:`
label, and an owner; large work is an epic with sub-issues.

Every PR description has three sections, in this order: Description (with
deploy notes), Testing evidence, and QA. `.github/pull_request_template.md`
starts it, and `AGENTS.md` (loaded by `CLAUDE.md` for Claude Code) has the
full rule. `npm run evidence` runs lint, typecheck, unit tests in UTC and four
other time zones, the storage tests and the Radix check, then prints a
Markdown table with the counts for the Testing evidence section. Add
`-- --build` for the production build, or `-- --e2e [spec ...]` to build and
run Playwright against the build in UTC, like CI.

### Continuous integration

`.github/workflows/ci.yml` runs on every push to `main` and every pull request.
The first job applies all migrations to an empty PostgreSQL database, fails if
`prisma/schema.prisma` and the migrations disagree, then runs lint (no warnings
allowed), typecheck, unit and storage tests, `npm audit` for high or critical
advisories in production dependencies, and a build. At the same time, six jobs
split the Playwright tests between them (shards), each on its own runner against
the production build with the server in UTC, on a desktop browser and a
phone-sized one. The required `Playwright (server in UTC)` check passes only
when every shard did, and a last job merges their reports.

Every CI run records a video, a trace and screenshots of each Playwright test
and keeps the merged HTML report as a run artifact for 14 days; the run summary
links to it. Open the zip with `npx playwright show-report <zip>`, or unzip it
and open `index.html`. Each shard also keeps its `test-results` folder, with
every test's `trace.zip` for https://trace.playwright.dev.

`.github/workflows/visual.yml` runs the visual regression screenshots on every
pull request and push to `main`. It isn't a required check: when a page
changes, the run fails and keeps a report with the expected, actual and diff
images for 14 days, linked from the run summary, but merging isn't blocked.

`.github/workflows/preview-smoke.yml` runs the Playwright tests tagged
`@smoke` (`tests/e2e/smoke.spec.ts`) against each Vercel preview once it is
deployed. Previews use their own database (`PREVIEW_DATABASE_URL`, #166), and
their builds apply pending migrations to it; every preview shares that one
database, so smoke tests stay read-only: no sign-ups, sign-ins or writes.
Preview URLs are behind Vercel Deployment Protection; the workflow sends the
`VERCEL_AUTOMATION_BYPASS_SECRET` repository secret as the
`x-vercel-protection-bypass` header and skips itself when the secret isn't
set. Run them locally with
`npm run test:e2e -- --grep @smoke`.

Lighthouse (`.github/workflows/lighthouse.yml`, with the budgets in
`lighthouserc.cjs`) checks `/`, `/login` and `/signup` of a deployment on
demand: in the Actions tab, open Lighthouse, click "Run workflow" and give the
deployment's `https://….vercel.app` address. It doesn't run on every preview:
CI's accessibility spec already checks those pages with axe, and each run
spent Vercel Active CPU (#663).

Dependabot (`.github/dependabot.yml`) opens weekly update PRs for npm packages,
with minor and patch updates grouped, and for GitHub Actions. Major versions
are skipped; security updates still arrive. `dependabot-auto-merge.yml` turns
on auto-merge for each Dependabot PR, so GitHub merges it once every required
check passes and leaves it open if one fails. It acts as a GitHub App rather
than with the built-in token, so `main`'s checks run after the merge
([docs/ci-and-deploys.md](docs/ci-and-deploys.md#dependabots-merges)).

CI also fails if any `@radix-ui` package is installed in more than one version
(`scripts/check-single-radix.mjs`). Duplicate Radix copies can break a menu
inside a dialog. The `overrides` entry in `package.json` keeps Prisma Studio on
the app's Radix release: it follows the dev dependency `@radix-ui/react-toggle`,
which no code imports, so Dependabot moves it with the app's Radix packages. It
also gives `typescript-eslint` minimatch 11, which fixes a denial-of-service
advisory (GHSA-g3hv-75wg-m249) that has no 10.x fix; remove that entry once
`typescript-eslint` depends on minimatch 11 itself. And it gives Prisma's
config loader (`@prisma/config`) `effect` 3.22.5, which fixes a ReDoS advisory
(GHSA-7589-6fvf-x4pw) in the 3.20.0 that Prisma 7.10.1 pins (#508), and Prisma
itself `mysql2` 3.25.0, which fixes a SQL injection advisory
(GHSA-f763-mv98-7rv9) in the 3.24.4 it pins. The app never connects to MySQL,
but CI's audit step fails on high advisories. Remove each entry once a Prisma
release depends on a patched version.

On the 1st of each month, `.github/workflows/maintenance-report.yml` opens a
"Monthly maintenance check" issue assigned to the repository owner, so GitHub
sends a notification. It lists major upgrades Dependabot skips, Dependabot PRs
stuck on a failing check, `npm audit` and CodeQL findings, the Node.js
end-of-life date, and a short checklist (usage and billing dashboards). It
closes the previous month's issue. Run it any time from the Actions tab
("Run workflow").

Every hour, `.github/workflows/uptime.yml` checks production the way a
visitor would (`scripts/uptime-check.mjs`: the login page and the signed-out
redirect; the previews' smoke tests check the API). Each check that finds the
site asleep spends Vercel Active CPU starting it, so it runs hourly and reaches
only the pages' function (#663). If it still fails after about two minutes of
retries, it opens a "Production is down" issue assigned to the repository
owner, and closes it with a note once the site answers again. The checks don't
touch the database, so they don't use Neon's free compute hours.

Every day, and after each merge that changes `package.json` or
`package-lock.json`, `.github/workflows/security-audit.yml` runs `npm audit` on
`main`'s production dependencies (`scripts/security-audit.mjs`, from the
lockfile, so without `npm ci`). A high or critical advisory opens one "Security
audit" issue, labelled `security-audit` and assigned to the repository owner,
listing each advisory, the installed version, the dependency that brings it in
and how to fix it. The workflow keeps the list current, comments when it
changes, and closes the issue once `main` is clean. CI's `npm audit` step fails
every pull request until then, even for an advisory against a package nobody
touched (#508), so the issue usually exists before a pull request runs into it.
Run it any time from the Actions tab, or locally with
`node scripts/security-audit.mjs` (add `--issue --dry-run` to see what it would
change on GitHub).

## Rate limits

`src/lib/rate-limit.ts` keeps request counters in the `RateLimit` table (a
sliding window per rule, keyed by a SHA-256 fingerprint of the IP address,
email or user, so none are stored in readable form). Limits, in
`src/lib/rate-limit-core.ts`: 30 login attempts per network and 5 failed
logins per account per 15 minutes, whether its email or its username was typed
(a successful login clears the account count), 5 sign-ups and 5 password reset requests per network per hour, 3 reset
requests per account per hour, 10 reset submissions per network per 15
minutes, 10 guest workspaces per network per hour, 30 invitations per user per
hour, 60 upload requests per user per 10 minutes, 120 direct messages per user per 10 minutes, 200 files
attached to notes and tasks and 600 check-ins of a user's devices per 10 minutes, and 20
returns from GitHub to connect a repository and 40 links to its pull requests and issues,
with the tasks sent there, per user per 10 minutes. Forms show "Too many …
Try again in N minutes"; API routes answer 429 with a `Retry-After` header.
The client IP is the first `x-forwarded-for` entry, which Vercel overwrites;
requests without one (local development, CI) skip the per-network limits.

## Sessions

A login stays signed in while it's used, the way GitHub, Google and Slack
work (`src/lib/session-lifetime.ts`): a session ends 30 days after it was last
used, and a year after logging in at the latest. Each day of use pushes the
end back, with at most one database write a day per session, made inside a
request that already reads it, so staying signed in adds no requests and never
wakes the database on its own. The cookie lasts the full year; the server
decides when a session really ends. Logging out ends that session and lands in
a new guest workspace on Home, like any visitor; resetting the password ends
all of them, and **Log out of other devices** on the Account page ends all but
the current one. When a session has ended, any page sends the visitor to log in
and back to that page afterwards.

## Installable app and offline reading

`src/app/manifest.ts` makes the site installable: Chrome and Edge offer
"Install app" in the account menu, and iPhones use Share → Add to Home Screen.
The service worker, `public/sw.js`, is plain JavaScript, so Turbopack and
webpack builds ship the same file. `src/components/pwa.tsx` registers it in
production builds only. It keeps a copy of each page you open and of the data
those pages load (tasks, notes, events, projects, goals), and offline it
serves those copies with an "offline" notice. A switch between tabs loads no
document, so the page hands the worker the lists it brought, which it saves as
the API's answers (`src/lib/offline-copies.ts`, #777); offline, a saved page
shows those when they're newer than its own. A list of tasks loads only the
start of each description, or none of it (#768), so a search offline doesn't
look through the rest. Saving, signing in, uploads and downloads of chat
attachments always go to the network; files on notes and tasks open offline
too, from the browser's own copies (see "Attachments" above). The worker hands
over every answer that a tab gets, also those it keeps nothing of, or the
browser would ask the server twice (#863). Saved
pages are deleted when you log out or open a signed-out page. Icons are drawn
from `src/lib/brand.ts` by `node scripts/generate-app-icons.mjs`. Playwright
blocks the service worker except in `tests/e2e/pwa.spec.ts`, which runs against
a production build.

## Project templates

The New project sheet can start from a template in
`src/lib/project-templates.ts`: Capstone, Sprint or Job search. Each one adds
starter tasks (some with subtasks, some repeating weekly), its first tasks on
the board, and recurring check-ins on the calendar. Dates count from the day
the project is created, in the creator's time zone.

## GitHub links

A project's page shows everyone in it the latest open pull requests and issues
of the project's GitHub repository. There are two ways to give it one:

- **Connect GitHub** (#487), for the project's owner and admins: any repository
  they can open on GitHub, private ones too, through a GitHub App called AI
  Multi. It shows once the app is set up (below).
- **Link repository**, for the owner: a public repository, by `owner/name` or
  its github.com address. It works without the app.

**A public link** is read by `src/lib/github.ts` from GitHub's public REST API,
which keeps answers for 10 minutes in the Next.js data cache, because GitHub
allows 60 requests an hour without a token. Set the optional `GITHUB_TOKEN`
(read-only access to public repositories is enough) to raise that to 5,000.
Private repositories are refused even when a token could see them: a name
proves nothing about whoever typed it.

**Connecting** is one trip to GitHub and back (`src/lib/github-connect.ts`).
GitHub asks the person which account is theirs, once, and the server asks
GitHub, with that account's token, which repositories both the person and the
app can open. If the app isn't installed anywhere they can reach, the trip goes
on to install it, on the repositories they choose. Then the project's page
opens a picker with those repositories, starting with the one that has the
project's name. The account comes first because
GitHub's install page never sends back someone whose organization already has
the app, and the installation GitHub names in the address after installing can
be forged, so the server never reads it. Connecting takes only a repository
from the person's own list, which lasts an hour, and imports nothing.

GitHub sends people back with a code that works once. When it was used already,
as by a reload, or came too late, the trip starts over by itself, once (#863).
Whatever else goes wrong, the project's page says what to do, and the server's
log has a line `github_app_request_failed` with the step, GitHub's status and
GitHub's name for the error. `incorrect_client_credentials` there means that the
client secret in Vercel isn't the app's.

The person's token is used for those questions, then forgotten. It's never
stored, and it ends by itself after eight hours. The app doesn't revoke it:
GitHub ends someone's authorization with their last token, and would ask for it
again on every trip.

What's stored is the person's GitHub username, on their account, and the
installation and repository, on the project, whose answers leave the two IDs
out. From then on `src/lib/github-app.ts` reads the repository as the app: it
signs a short JWT with the app's key and gets an installation token, good for
an hour, for that one repository and for reading only. Two things below take a
token of their own: failing checks, which read workflow runs, and sending a task
there, which writes. The server keeps the tokens in memory, never in the
database, a cache or an answer to the browser.
What the panel reads isn't stored either, except for failing checks (below):
GitHub is asked when someone opens the project's page. When the app was
uninstalled or suspended there, or lost the repository, the page says so and
offers Reconnect.

### Pull requests on tasks

In a connected project, pull requests show on the tasks they name and can move
them (#283):

- **Naming a task:** AM-142 in a pull request's branch name, title or
  description links it to that task. "Fixes", "Closes" or "Resolves AM-142" also
  marks the task done when the pull request merges, "Part of" and "Refs AM-142"
  only link, and "Skip AM-142" prevents a link. Code in the description doesn't
  count (`src/lib/github-mentions.ts`). The address of a pull request or an
  issue of the repository, pasted on the task's page, links too, until someone
  removes it.
- **Moving a task:** two switches in the project's GitHub section, both on from
  the start and changed by its owner and admins. An open pull request moves a To
  do task to In progress, and merging one that fixes the task moves it to Done.
  "Part of" moves nothing. A task moves only as its pull request opens or
  merges, so whoever moves it afterwards has the last word, and one merged
  before the repository was connected finishes nothing. The history says "via
  GitHub (PR #12)".
- A pull request reaches only the tasks of the connected project, whatever it
  names. A task that leaves the project leaves its pull requests behind.

Nothing runs on a timer, and the app has no webhook (`src/lib/github-sync.ts`).
A sync starts once a page that shows the project's tasks is sent, so no page
waits for GitHub, when someone comes back to such a page, or with **Sync now**. A
project syncs at most every 2 minutes, however many people have it open: one SQL
statement checks the last sync's time and takes the next one. A sync asks for
the pull requests that changed since the last one, newest first, usually in one
request. It sends the last answer's `ETag`, so GitHub can answer only that
nothing changed, which doesn't count toward its limits. GitHub ties an `ETag` to
the token it came with, so a server with a new token (they last an hour) gets
the last 30 pull requests again. Issues are asked for in the same way, but only
in a project that syncs new ones (below) or where someone linked one, and so are
the default branch's workflow runs, for its failing checks (below). The rules
are in `src/lib/github-sync-core.ts`, and what a task shows is in `TaskLink`.

What a sync changed shows in the other open tabs at once when live updates are
on (below), and in the tab that set it off a few seconds later. Coming back to a
tab makes the sync first, for up to 3 seconds, so what was just merged is there.

### New issues as tasks

**Sync new issues** (#488) is a switch in a connected project's GitHub section,
off from the start, for its owner and admins, with a "?" that explains it. While
it's on, each issue opened on GitHub becomes a task in the project and follows
the issue. The ones that were there before can be imported (below), and pull
requests stay on GitHub. A sync writes nothing to GitHub.

- **What a task takes from its issue:** the title, the description, the labels
  and the assignee. Closing the issue marks the task done, and reopening it moves
  it back to To do. While the issue is open, pull requests move the task like any
  other.
  - The description keeps its Markdown. A template's hidden comments go, and
    pasted pictures and folded blocks, which GitHub writes in HTML, become
    Markdown. Pictures show as links: on a public repository they're a stranger's,
    and loading one would tell its address who reads the task.
  - Labels match the project's by name, whatever their case. Missing ones are made.
  - The assignee is the project's member who connected that GitHub account (see
    "Connecting" above), or nobody. A project's owner isn't among its members, so
    an issue assigned to them leaves the task unassigned. GitHub tells people that
    an issue is theirs, so AI Multi doesn't.
- **What people change here:** everything else, such as priority, due date,
  subtasks, comments and files. What comes from the issue shows with **Edit in
  GitHub**, and a change to it is refused wherever it's made: on a page, on
  several tasks at once, in an AI app or on a phone.
- **One task for each issue:** `SyncedIssue` has a row for every issue that
  became a task, or was made from one (below), with the issue's number in its key,
  so no two syncs make it twice, and a task that was deleted for good or moved to
  another project doesn't come back.
- **Turning it off** keeps the tasks. People can change all of them from then on,
  so they never follow GitHub again, even once it's back on: that would overwrite
  what people wrote. A task that moves to another project stops following too, and
  so do all of them when the repository is disconnected.

A sync reads up to 300 issues, the ones that changed last. If more changed since
the one before, the others become tasks, or bring theirs up to date, when they
change again. GitHub doesn't say that an issue was deleted, so its task stays as
it was. What a task takes is worked out in `src/lib/github-issues-core.ts` and
written by `src/lib/github-issues.ts`.

### Importing issues

**Import issues** (#489), beside Sync now, brings in the issues a connected
repository already has, for the project's owner and admins. It asks for the open
ones, the closed ones or both, shows how many those are by GitHub's search, and
takes up to 2,000 at once.

- **What comes of it:** a task for each issue, like the ones a sync makes, and
  done if the issue is closed. While Sync new issues is on, the tasks follow
  their issues. Otherwise they're people's to change from the start, and link to
  their issues.
- **Never twice:** an issue that became a task before, by an import or a sync, is
  skipped (`SyncedIssue`), also when that task was deleted for good.
- **How it runs:** the browser asks for one page of 100 issues after another, and
  each request writes the page's tasks and how far the import got
  (`ProjectImport`) together. So nothing is lost when someone clicks Cancel,
  closes the page or loses the connection, and **Resume import** goes on from
  there, for another admin too. GitHub lists pull requests among the issues, so a
  repository with many of them takes more requests.
- **The summary** says how many issues it created, skipped and failed, and why.
  One that can't be saved keeps none of the others out.

GitHub's part is `src/lib/github-import.ts`. The rest is shared by every import
into a project: `src/lib/import/` and `src/components/import/`.

### Sending a task to GitHub

**Send to GitHub** (#490), in a task's ⋯ menu on its page and on the Tasks page,
opens an issue from the task in the repository its project is connected to. It's
there for everyone who can edit the task, as long as the task has no issue, and
asks first: the issue can't be taken back from here.

- **What the issue gets:** the task's title, its description, which is Markdown
  already, and a last line, "From AI Multi: AM-142", that links to the task. A
  title over GitHub's 256 characters is cut, and starts the text in full.
  - Labels go along when the repository has them, whatever their case. GitHub
    would make the others.
  - So does the assignee, if they connected a GitHub account that the
    repository's issues can be assigned to.
- **Afterwards** the task links to the issue. While Sync new issues is on, it also
  follows the issue, like a task a sync made: its labels and its assignee are the
  issue's, so one that GitHub doesn't have comes off the task. The line that leads
  back to the task stays out of its description.
- **One issue for each task:** GitHub is asked while the project is locked, so two
  people who send a task at once open one issue, and no sync or import makes a
  second task of it.
- **When GitHub refuses**, say because the repository's issues are turned off, the
  question says why and nothing changes. When its answer gets lost, the issue may
  be there, so nothing asks again by itself: the question says to look first.

That's one request to GitHub, and one more for the labels of a task that has some.
What the issue says is in `src/lib/github-send-core.ts`, and
`src/lib/github-send.ts` sends it.

### Failing checks

When the last run of a workflow on a connected repository's default branch
failed, the project's GitHub section offers a task for it, such as "Fix failing
check: CI", with **Create task** and **Dismiss** (#491). Everyone in the project
sees the offer and can take it, and then it goes for all of them.

- **What counts:** the last run of each workflow that passed or failed, among the
  branch's last 100 that ended. One that was cancelled or skipped says nothing
  about the branch, and neither does a pull request's, which checks what the pull
  request changes.
- **The task** links to the run and the commit, and names both. From then on it's
  a task like any other: nothing that happens to the check changes it.
- **Never twice:** `FailingCheck` has a row for each workflow, with the last
  failure the project offered a task for and what became of it. That run is never
  offered again: not once someone dismissed it, not once its task is deleted, and
  not when it's run again and fails again. A later run that fails is another
  failure. While the task of an earlier one is open, the offer names it, because
  it may well be for this one too.
- **When the check passes,** in a later run or in the same one when it's run
  again, the offer goes. A task that someone made stays.

It's one more request for each sync, and another one for the workflows' names when
there's a new failure, because a run can go by a name of its own. When GitHub
doesn't list the runs, the offers stay as they are and the rest of the sync goes
on. The rules are in `src/lib/github-checks-core.ts`, and
`src/lib/github-checks.ts` writes what they change.

### Setting up the AI Multi app

The app's name, addresses and permissions are in
`scripts/github-app/manifest.json`: it reads metadata, pull requests and
actions, reads and writes issues, and has no webhook. Creating it takes one
click on GitHub, on a computer with this repository:

1. Run `npm run github-app:create` and open the address it prints, in a browser
   logged in to the GitHub account that will own the app. Click **Continue on
   GitHub**, then **Create GitHub App for …**. App names are unique on GitHub:
   if "AI Multi" is taken, type another one there first.
2. The script gets the app's settings from GitHub and writes them to
   `.env.github-app`, which git ignores: `GITHUB_APP_ID`, `GITHUB_APP_SLUG`,
   `GITHUB_APP_CLIENT_ID`, `GITHUB_APP_CLIENT_SECRET` and
   `GITHUB_APP_PRIVATE_KEY`. It prints none of them.
3. In Vercel, open the project's **Settings > Environment Variables**, choose
   **Import .env** and pick that file. Select only **Production**, turn on
   **Sensitive**, and save. Then delete the file: Vercel has the only copy the
   app needs.
4. Redeploy. The deploy check wants all five settings or none, and a key it can
   read. A project's page now shows **Connect GitHub**.

On the app's page on GitHub, leave **User-to-server token expiration** on, as it
is from the start (under **Optional features**). Without it, people's tokens
never end, so the app revokes them, and GitHub asks to authorize it on every
trip.

GitHub only sends people back to the addresses in the manifest, so connecting
stays off on previews, whose addresses change. To try it on your own computer,
`npm run github-app:create -- --url http://localhost:3000` creates an app of
your own; copy its settings to `.env`. To change the key or the client secret,
make a new one on the app's page on GitHub, put it in Vercel, redeploy, and
then delete the old one. Removing the five settings takes Connect away, and
connected repositories then show only if they're public.

In tests, `tests/e2e/github-stub.ts` stands in for GitHub (Playwright's global
setup, on the E2E port + 1000), and `tests/e2e/github-app-stub.ts` for the
app's part of it, with the pages a person clicks through, codes that work once,
pull requests and issues that a test opens, changes and closes, the issues that
tasks were sent as, and workflows whose runs pass or fail as a test says.
`GITHUB_API_URL` points the app at them; it's refused in production.

## Database backups

Every day at about 07:00 UTC, Vercel Cron calls `/api/cron/backup`
(`vercel.json`). It exports every table to one gzipped JSON file in the private
R2 bucket under `backups/database/` and keeps the newest 30. Login sessions,
password reset tokens, pending upload slots and the repositories someone may
connect (see "GitHub links" above) are left out; they're
short-lived and useless after a restore. So are the Android app's records of
what changed (#688, #746): a restore makes every phone read everything again at
its next sync, and each project chat when it's opened, and drop what the backup
doesn't have; and where its push messages
go (#689), which each phone sends again with its next sync; and which devices keep
attached files (#743), which each says again at its next check-in. The files
themselves are on people's devices, so a backup holds only their names and
previews. A second call within 20
hours does nothing, so the route is safe to leave public; set `CRON_SECRET` in
Vercel to require it anyway. Locally the backups go to `./backups/` (ignored by
git).

To restore: create an empty database (for example a new Neon branch), run
`npx prisma migrate deploy` against it, then
`RESTORE_DATABASE_URL="<target>" npm run restore:database -- <backup.json.gz>`.
Add `DOTENV_CONFIG_PATH=.env.r2` and `--from-r2 latest` to fetch the newest
backup straight from R2. The script refuses targets that already have data
and checks that the target has the backup's migrations. It restores in one
transaction, so a failure leaves the target empty.

Deploys skip `prisma migrate deploy` when they bring no new migration, so the
build doesn't wake the database (#510): R2 remembers which migrations the last
successful run applied to which database, by a fingerprint that never holds
the URL. A restore into a new database migrates on its next deploy, because
its fingerprint is new. After rolling a database back in place instead (a
point-in-time restore in Neon's console), set `ALWAYS_RUN_MIGRATIONS=true` in
Vercel for one deploy, then remove it. `DEPLOYMENT_CHECKLIST.md` ("Database and
migrations") has the details.

## Daily cleanup

Every day at about 09:00 UTC, after the backup, Vercel Cron calls
`/api/cron/cleanup` (`src/lib/daily-cleanup.ts`). It deletes:

- expired login sessions, used or expired password reset tokens and expired
  rate-limit counters;
- guest workspaces that started more than 30 days ago and have no valid
  session (guests have no password, so nobody can open them again), with
  their tasks, notes, events, projects and stored chat files. A guest that is
  in a real user's project, or whose project has a real member, is left alone.
  One that still holds only its sample goes sooner, when its browser logs in to
  an account (#544);
- chat uploads that expired without being attached, with their stored files;
- attached files that wait in R2 with no device left that needs them, or since
  almost 7 days ago, and those whose attachment is gone (see "Attachments" above);
- the repositories someone could connect, an hour after GitHub listed them (see
  "GitHub links" above);
- hourly email counts older than 35 days (see "Free-tier usage" below);
- sign-ins older than a year (see "Users" below);
- AI apps' MCP tool calls older than 30 days, sign-in's codes a day after they
  expire, expired refresh tokens, apps disconnected more than 30 days ago, and
  app registrations older than 30 days that no connection uses (see "AI apps
  over MCP" above);
- what's known of the files on phones whose sign-in ran out, which aren't devices
  any more (see "Attachments" above);
- stored calendar feeds that no link points to any more (see "Calendar feeds"
  below; replacing or turning off a link normally deletes its feed at once);
- the Android app's records of what changed, in the project chats too, after 91
  days, a day after no cursor can need them (see "The Android app" above).

It answers with the counts. A repeat call finds nothing new, so the route is
safe to leave public; with `CRON_SECRET` set it is required, as for backups.

## Calendar feeds

A calendar subscription link (`/api/calendar/<token>.ics`, SMART-09) serves a
stored copy of the person's feed, so calendar apps, which fetch on their own
schedule day and night, don't wake the database (#497). The copies live in the
private R2 bucket under `calendar-feeds/`, named by a SHA-256 hash of the
token, so the bucket never holds a working link
(`src/lib/calendar-feed-store-core.ts`).

- Changes to events, dated tasks, project names and project members rebuild
  the feeds of the people with a link who see them, after the response and
  while the database is awake anyway. Changes for one person within about 2
  seconds share one rebuild. A route that writes events, tasks, projects or
  members must call `refreshCalendarFeeds`; a unit test checks every API route.
- A link with no stored copy yet is built on its first fetch, then stored.
- Replacing or turning off a link deletes its copy at once and leaves an empty
  marker, so a calendar app still subscribed to the old link gets a 404 without
  a database lookup.
- When what a feed contains or how it is written changes, bump
  `CALENDAR_FEED_VERSION` (a unit test pins it to the output): every stored
  copy is then rebuilt on its next fetch, and the daily cleanup deletes the old
  ones.

A Vercel preview with its own database (`PREVIEW_DATABASE_URL`) and
`next dev` build the feed on every fetch, as before, so a preview never
writes into production's bucket. `next start` without R2, as in the e2e
tests, stores the copies in the system's temporary folder.

## Live updates

When someone changes a task, a message or anything else in a shared project,
the other members with the app open see it within a few seconds, without
reloading, and a quiet open tab makes no requests (#496). What someone changes
on their phone shows on their own open pages the same way, even when nobody
else can see it (#744). The server pushes a small hint through a Cloudflare
Worker (`realtime/`), and the pages it reaches ask the app what changed.

- **After a change**, the route calls `notifyLive` (`src/lib/realtime-server.ts`),
  most through the write's follow-up (`runFollowUps`). After the response
  (`after()`), it names the people concerned (a project's owner and members, or
  a direct chat's two people) and sends the Worker one `POST /notify`, signed
  with `REALTIME_SECRET` (an HMAC of the body and the time). It's skipped when
  only one person is concerned, unless the change came from their phone, which
  none of their pages shows yet. A `change` also tells the people's Android
  phones to sync ("The Android app", push messages); a new chat message sends
  them a message of its own. The hint says only what
  kind of thing changed (`change`, `chat` or `direct`) and the project's or
  people's IDs, never a title or text. A unit test checks that every route that
  changes shared data sends one.
- **The Worker** (`realtime/src/index.ts`) checks the signature and passes the
  hint to one Durable Object per person, which holds that person's open
  sockets through the Hibernation API, so a quiet socket costs nothing, and
  answers each tab's `ping` with `pong` without waking. A socket opens with a
  token from `/api/realtime/token`: the person's ID and an expiry an hour
  away, signed with the same secret, so it opens that person's channel and no
  other. Tokens, signatures and hints are in `src/lib/realtime-protocol.ts`,
  shared by the app, the Worker and the e2e stand-in.
- **In the browser** (`src/lib/live-updates.ts`), one visible tab holds the
  socket for every tab of its browser (Web Locks) and passes hints on through
  a `BroadcastChannel`. A tab gathers hints for a second, then asks the
  question that coming back to it asks: the sidebar counts with their stamp,
  and only if something changed does it draw the page again (#685). A hint
  for a chat updates the counts on pages that show no chat. While connected,
  the open chat stops checking on a timer and checks on a hint. A hidden tab
  only notes that it missed something and refreshes when it's shown, and a
  request a tab makes carries its ID (`x-live-tab`), so its own change doesn't
  refresh it again. What changed while a page was loading, before its tab could
  hear of it, shows too (#777): the tab with the socket says when the newest
  hint came, and a tab that opens the socket itself sends its stamp along when
  it asks for the token, and hears whether anything changed since.
- **Guarding the free plan's 100,000 requests a day**, which everyone shares
  (`src/lib/live-updates-core.ts`): only someone who shares a project with
  another member, or has the Android app connected, connects (`hearsLive` in
  `src/lib/realtime-core.ts`). A tab waits 1, 2, 4, 8 seconds and so on, up to 5
  minutes and with up to a quarter more at random, before each new attempt,
  and after 10 failed attempts in an hour it stops until the tab is shown
  again or reloaded. A hidden tab lets the socket go after a minute. When the
  token route answers that live updates are off, every tab stops until a
  reload. Whatever can't connect works as before: pages refresh when people
  come back to them, and the open chat checks every 7 seconds.

Without `REALTIME_URL` and `REALTIME_SECRET`, nothing connects. To turn it on
(the owner, once; it runs on the free plan of the Cloudflare account that
holds R2):

1. In `realtime/`, run `npm install`, `npx wrangler login` and `npm run deploy`,
   which prints the Worker's address.
2. Generate a secret with
   `node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))"`
   and enter it in the Worker with `npx wrangler secret put REALTIME_SECRET`.
3. Add the same secret and the address in Vercel with
   `npx -y vercel@latest env add REALTIME_SECRET production` and
   `npx -y vercel@latest env add REALTIME_URL production`, then redeploy.

To run it locally, put `REALTIME_SECRET="<32 or more characters>"` in
`realtime/.dev.vars` (ignored by git), run `npm run dev` in `realtime/`, and
set `REALTIME_URL="http://127.0.0.1:8787"` and the same secret in `.env`.
`npm run check` in `realtime/` builds the Worker without deploying it. The
e2e tests use a stand-in that speaks the same protocol
(`tests/e2e/realtime-stub.ts`), so no test calls Cloudflare.

## Free-tier usage

The app runs on free plans, so `/usage` shows how close it is to each limit:
attachments (the chats' files, and those of notes and tasks on their way to
people's devices) against the app's own R2 cap, everything in R2 (attachments
plus the database backups, from one list request) against R2's free 10 GB, the
database's size against Neon Free's storage, and emails sent in the last 24
hours against the email provider's daily limit (`EmailHourlyCount`, written by
every send). With the optional `NEON_API_KEY` and `NEON_PROJECT_ID`, it also
shows this month's Neon compute in CU-hours against the free 100, with where
the month ends up at this pace, read from Neon's API (which never wakes the
database) at most every 10 minutes. Bars turn amber at 70% (60% for compute,
since Neon suspends the database past it) and red at 90%. It links to the
Vercel, Neon and Cloudflare dashboards for what the app can't read itself. The
limits, with the day each was checked and its source, are in
`src/lib/free-tier-limits.ts`.

Only the accounts in the optional `ADMIN_EMAILS` variable (comma-separated,
each with a confirmed email) can open it, from the profile menu. Everyone
else, signed in or not, gets the same 404 as for a page that doesn't exist.
The page measures when it opens and never polls.

## Users

`/users`, behind the same `ADMIN_EMAILS` check, lists every account (guests
left out), newest first: name, username, email, when it signed up, whether
the email is confirmed, its sign-ins, when it was last active and how many
tasks, notes, events, projects and chat messages it has. Each person's page
adds the sign-in history and the kinds of things they did. It shows dates and
counts only, never titles or messages.

- Every new session writes a `SignInEvent` (`src/lib/auth.ts`): password,
  Google or guest, whether it made the account, the browser and system
  ("Chrome on Windows", from `src/lib/sign-in-history-core.ts`) and the
  country from Vercel's `x-vercel-ip-country` header. No IP addresses. The
  daily cleanup deletes sign-ins after a year.
- `User.lastActiveAt` is set at sign-in, then refreshed by requests that
  already read the session once it's an hour old: at most one write an hour
  per person, never a request of its own.
- Once a week, each address in `ADMIN_EMAILS` gets an email with how many
  people signed up in the last full week, Monday to Sunday in UTC, and a link to
  `/users` (`src/lib/signup-summary.ts`): the number only, no names. Guests
  don't count, and a week without sign-ups sends nothing. The daily reminders
  job (`/api/cron/reminders`, 13:00 UTC) sends it on Monday, and tries again the
  next day if that didn't work. A `SignupSummary` row for each week and address
  keeps a repeat call from sending it twice.

## Feedback

Accounts (not guests) have **Send feedback** in the profile menu, right under
Account settings (`src/components/feedback-dialog.tsx`). The message, up to
2,000 characters, goes to `POST /api/feedback`, which emails every address in
`ADMIN_EMAILS` with the sender's name, username and email, whether they may be
emailed about it, and a link to their page on `/users`. Nothing is stored.
Each person can send five an hour (`RATE_LIMITS.feedbackUser`). If no email
reaches an admin, the dialog says so and keeps the message for another try.

## Visits

Production counts page views anonymously with Vercel Web Analytics
(`@vercel/analytics`, `src/components/web-analytics.tsx`): no cookies and no IP
addresses. Each address is sent without its query string or fragment, where
reset, confirmation and invitation links keep their secrets, and with ids
replaced by `:id` (`src/lib/web-analytics-core.ts`). The root layout renders it
only when `VERCEL_ENV` is `production` and never for the accounts in
`ADMIN_EMAILS`, so previews, local servers, tests and the owner's own visits
use none of Hobby's 50,000 events a month. At that limit Vercel pauses
counting and bills nothing. `/usage` lists the limit and links to the project's
Web Analytics page. Web Analytics must be turned on once in the Vercel project
(Analytics → Enable).

## Tech Stack

- Frontend: Next.js App Router, React, TypeScript, Tailwind CSS
- Backend: Next.js Route Handlers / Server Actions
- Database: PostgreSQL, Prisma ORM, pgAdmin 4
- Storage: local filesystem, Vercel Blob, or private AWS S3 with hybrid routing
- Deployment: Vercel
- Live updates: optional Cloudflare Worker with Durable Objects (`realtime/`)
- Email: optional Gmail SMTP, Brevo or Resend; in-app invitations work without email

## Screenshots

Home is at the top of this page. The pictures come from a made-up demo workspace and follow your GitHub theme; `npm run screenshots` takes them again ([CONTRIBUTING.md](CONTRIBUTING.md#screenshots)).

### Tasks

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/tasks-desktop-dark.png">
  <img src="docs/screenshots/tasks-desktop-light.png" alt="The Tasks page: tasks grouped by project, then by overdue, today, upcoming and done, each with its number, priority, due date and a Mark done button.">
</picture>

### A project

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/project-desktop-dark.png">
  <img src="docs/screenshots/project-desktop-light.png" alt="A project's Overview: its description, status and priority, then health and insights with progress, overdue, done this week and stale tasks, and a burn-up chart.">
</picture>

### Project chat

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/project-chat-desktop-dark.png">
  <img src="docs/screenshots/project-chat-desktop-light.png" alt="A project's chat between two teammates, with a New messages line above the two they haven't read yet.">
</picture>

### On a phone

<p>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/home-phone-dark.png">
    <img src="docs/screenshots/home-phone-light.png" width="200" alt="Home on a phone, with what's on now and next, the day's counts and the bottom navigation bar.">
  </picture>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/tasks-phone-dark.png">
    <img src="docs/screenshots/tasks-phone-light.png" width="200" alt="Tasks on a phone, grouped by project and due date.">
  </picture>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/project-phone-dark.png">
    <img src="docs/screenshots/project-phone-light.png" width="200" alt="A project's Overview on a phone.">
  </picture>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/project-chat-phone-dark.png">
    <img src="docs/screenshots/project-chat-phone-light.png" width="200" alt="A project's chat on a phone.">
  </picture>
</p>


### Calendar

**Calendar** in the sidebar (and in the phone's bottom bar) opens two views of your events, switched with the tabs at the top of the page. It opens the one you used last. Both views share the header, with **New event** and **Subscribe** (a private feed for Google, Apple or Outlook calendars).

- **Agenda** (`/events`, G then E) for today and the next 60 days by day, with quick entry, search and a project filter.
- **Month** (`/events/calendar`, G then C) for a month grid of events and due tasks, with the selected day's details.

Trash sits at the bottom of the sidebar, next to Collapse.

### Boards

**Boards** in the sidebar opens two views, switched with the tabs at the top of the page:

- **Kanban View** (`/board`) for organizing personal and project tasks by status across the workspace.
- **Tree View** (`/tree`, each page at `/tree/<id>`) for private hierarchy pages, such as Study Plan or Career Plan: root, child and sibling nodes, renaming, colors and sizes, dragging a node with everything under it, "Move to…", and undo (Ctrl+Z).

The Tree View's keyboard support and a Mind View are tracked in the issues (#257 to #267).
