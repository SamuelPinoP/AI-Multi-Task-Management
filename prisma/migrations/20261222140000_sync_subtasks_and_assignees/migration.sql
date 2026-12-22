-- Sync with the Android app (#742): subtasks, who a task is assigned to, and a project's people. As for the rest
-- (20261220120000_add_sync_records), a row's updatedAt shows most changes, and triggers record the others in
-- "SyncRecord", whichever code or cascade makes them. What this adds is recorded under kinds of its own, which only
-- app versions that know them read (src/lib/mobile/sync-server.ts), so the records of the five kinds that sync
-- already, and what every other version gets, stay exactly as they were:
--   'subtask': a subtask was deleted for good, left a project, got or lost a label, or lost its assignee as below;
--   'assignee': another task lost its assignee because that person's place in the project was deleted;
--   'members': the project "itemId" got another list of people, or a name in it changed.

-- Tasks deleted for good: subtasks too now, also those that go with their parent.
CREATE OR REPLACE FUNCTION "sync_record_task_deleted"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO "SyncRecord" ("kind", "itemId", "userId", "projectId", "at")
  SELECT CASE WHEN o."parentId" IS NULL THEN 'task' ELSE 'subtask' END, o."id", o."userId", o."projectId", now() AT TIME ZONE 'utc'
  FROM "sync_old" o
  WHERE EXISTS (SELECT 1 FROM "User" u WHERE u."id" = o."userId") OR EXISTS (SELECT 1 FROM "Project" p WHERE p."id" = o."projectId");
  RETURN NULL;
END $$;

-- A task's labels changing: a subtask's too now.
CREATE OR REPLACE FUNCTION "sync_record_labels_changed"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO "SyncRecord" ("kind", "itemId", "userId", "projectId", "at")
  SELECT CASE WHEN t."parentId" IS NULL THEN 'task' ELSE 'subtask' END, t."id", t."userId", t."projectId", now() AT TIME ZONE 'utc'
  FROM "Task" t WHERE t."id" IN (SELECT "taskId" FROM "sync_rows")
    AND EXISTS (SELECT 1 FROM "User" u WHERE u."id" = t."userId");
  RETURN NULL;
END $$;

-- A subtask that leaves a project, which it does with its parent.
CREATE TRIGGER "sync_record_subtask_moved" AFTER UPDATE OF "projectId" ON "Task" FOR EACH ROW
  WHEN (OLD."projectId" IS NOT NULL AND OLD."projectId" IS DISTINCT FROM NEW."projectId" AND NEW."parentId" IS NOT NULL)
  EXECUTE FUNCTION "sync_record_moved"('subtask');

-- Deleting a member takes them off their tasks without moving the tasks' updatedAt. Anything else that changes an
-- assignee moves it, and needs no record.
CREATE FUNCTION "sync_record_unassigned"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM "User" u WHERE u."id" = NEW."userId") THEN
    INSERT INTO "SyncRecord" ("kind", "itemId", "userId", "projectId", "at")
    VALUES (CASE WHEN NEW."parentId" IS NULL THEN 'assignee' ELSE 'subtask' END, NEW."id", NEW."userId", NEW."projectId", now() AT TIME ZONE 'utc');
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER "sync_record_task_unassigned" AFTER UPDATE OF "assigneeId" ON "Task" FOR EACH ROW
  WHEN (OLD."assigneeId" IS NOT NULL AND NEW."assigneeId" IS NULL AND NEW."updatedAt" = OLD."updatedAt")
  EXECUTE FUNCTION "sync_record_unassigned"();

-- Someone added to a project, removed or renamed, with an account or without: everyone in the project hears of it. A
-- project that is being deleted has nobody left to tell.
CREATE FUNCTION "sync_record_member_list_changed"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO "SyncRecord" ("kind", "itemId", "userId", "projectId", "at")
  SELECT 'members', p."id", NULL, p."id", now() AT TIME ZONE 'utc'
  FROM "Project" p WHERE p."id" = COALESCE(NEW."projectId", OLD."projectId");
  RETURN NULL;
END $$;
CREATE TRIGGER "sync_record_member_list_changed" AFTER INSERT OR DELETE OR UPDATE OF "name" ON "ProjectMember"
  FOR EACH ROW EXECUTE FUNCTION "sync_record_member_list_changed"();
