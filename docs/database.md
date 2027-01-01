# Database

PostgreSQL through Prisma. Setup is in [development.md](development.md#setup); where the production and preview databases live is in [ci-and-deploys.md](ci-and-deploys.md#where-things-run).

## The shared local database

A checkout's `.env` usually points at one local database that the owner migrates. Never run `prisma migrate deploy` against a database you don't own: use your own (below).

## A throwaway database

For tests, or when the shared local database must stay untouched, use your own cluster on a free port:

1. `initdb -U app --pwfile=<file holding "app"> -A scram-sha-256 <pgdata>` in a scratch folder.
2. `pg_ctl -D <pgdata> -o "-p <port> -c listen_addresses=localhost" start` (in the background: it keeps the shell attached), then `createdb -h localhost -p <port> -U app app_test`.
3. Point `DATABASE_URL` at it with CI's user and password, run `npx prisma migrate deploy`.
4. Stop it with `pg_ctl -D <pgdata> -m fast stop`. If every e2e test times out at the first heading, the cluster stopped (Prisma "P1001"): check `pg_isready -h localhost -p <port>`.

Never run `prisma migrate deploy` against a database you don't own: the shared local one is migrated by the owner.

## Migrations

1. Bring your database up to date (`npx prisma migrate deploy`).
2. Edit `prisma/schema.prisma`.
3. Create `prisma/migrations/<YYYYMMDDHHMMSS>_<name>/` and write its SQL with `npx prisma migrate diff --from-config-datasource --to-schema prisma/schema.prisma --script -o prisma/migrations/<folder>/migration.sql`. Check that the file holds only SQL.
4. Deploy again, then `npx prisma generate`.

- Migrations stay additive (new tables, nullable columns, indexes). Anything that drops or rewrites data needs the owner's OK.
- Use a timestamp later than the newest migration on `main`, and check again after merging `main` in: collisions happened twice.
- Dropping a column, table or enum value takes two deploys. First stop using it (`@ignore` a column's field, or Prisma keeps selecting it), then drop it in a later PR.
- CI fails if `schema.prisma` and the migrations disagree. It doesn't compare triggers, or checks such as `Attachment_one_parent` (#743: an attachment is on exactly one thing) and `Attachment_recording_whole` (#783: a recording has a length and a state of its words, and any other file neither).
- Triggers on `Task`, `Note`, `Event`, `Label`, `TaskLabel`, `TaskDependency`, `ProjectMember`, `Project` and `Attachment` write `SyncRecord` rows for the Android app's sync (#688, `20261220120000_add_sync_records`; #742, `20261222140000_sync_subtasks_and_assignees`; #748, `20261222233000_add_phones_to_attachments`; #787, `20270101200000_sync_task_details`): deletes, moves out of a project, label changes, assignees who go with their place in the project, what blocks a task, a task's section, goal or note deleted for good, deleted files, changes of access and of a project's people, whichever code or cascade makes them. They only add rows there: one that updated another row of the same transaction would have PostgreSQL check that row's foreign keys again, and fail deletes that cascade. What only newer versions of the app read has a `kind` of its own, so the others' records stay as they were. Renaming or dropping a column they read means rewriting them in the same migration. `tests/e2e/mobile-sync.spec.ts` drives each one, and `mobile-files.spec.ts` the files'.
- The last `SyncRecord` of a task, note or event that's gone has to be the one of its deletion, with its owner and its project, unless it went with its owner's account: it says whose phones may send the item back (#750, `mayGoBack` in `src/lib/mobile/sync-core.ts`).
- Triggers on `ProjectComment` write a `ProjectChatChange` row for each message added, edited, pinned or deleted, for the Android app's project chats (#746, `20261222235000_add_project_chat_changes`). Each change takes its chat's turn, an advisory lock that ends with its transaction, so the rows appear in the order of their IDs: a long transaction that changes messages holds up everyone who writes in that chat. `tests/e2e/mobile-chat.spec.ts` drives them, the order too.
- The trigger `task_link_task_moved` on `Task` (#283, `20261222120000_add_github_pull_requests`) deletes a task's pull requests and issues when the task leaves its project, whichever code moves it, so another project's people never see them. A task that followed one of those issues (#488) no longer does. `tests/e2e/project-github-sync.spec.ts` drives it.
- `SyncedIssue` (#488) has a row for each GitHub issue that became a task of a project or was made from one (#490), and keeps it once the task is gone, so the issue never becomes a second one. Only `setProjectRepository` (`src/lib/github-sync.ts`) deletes them, when the project gets another repository or none.
- `ProjectImport` (#489) has how far a project's import from each source got, so it can go on from there. The next import from that source replaces the row, and `setProjectRepository` deletes GitHub's.
- `FailingCheck` (#491) has a row for each workflow that failed on the default branch of a project's connected repository: the last run the project offered a task for, and what became of the offer. It stays once the task is gone or the check passes, so no failure is offered twice, and only the failure of a later run takes its place. `setProjectRepository` deletes them.

## Times in the database

- Prisma stores UTC in `timestamp without time zone`. In raw SQL use `now() AT TIME ZONE 'utc'`, never a Date parameter.
- `timestamptz` columns (such as `RateLimit.expiresAt`) compare with SQL `now()`; Prisma's `lt: new Date()` shifts by the database's zone there.
- On a Neon cold start, Prisma's 5-second interactive-transaction default can be too short.
