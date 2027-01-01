-- Sync with the Android app (#787): the rest of a task, such as its section and what blocks it. As before
-- (20261220120000_add_sync_records), a row's updatedAt shows most changes, and triggers record the others in
-- "SyncRecord", whichever code or cascade makes them. These have kinds of their own, 'task_details' and 'subtask_details',
-- which only app versions that know them read (src/lib/mobile/sync-server.ts), so the records every other version reads,
-- and what it gets, stay exactly as they were.

-- What blocks a task, also when a task that blocked it is deleted for good. A task deleted itself is gone already, and has
-- a record of its own.
CREATE FUNCTION "sync_record_blockers_changed"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO "SyncRecord" ("kind", "itemId", "userId", "projectId", "at")
  SELECT CASE WHEN t."parentId" IS NULL THEN 'task_details' ELSE 'subtask_details' END, t."id", t."userId", t."projectId", now() AT TIME ZONE 'utc'
  FROM "Task" t WHERE t."id" IN (SELECT "taskId" FROM "sync_rows")
    AND EXISTS (SELECT 1 FROM "User" u WHERE u."id" = t."userId");
  RETURN NULL;
END $$;
CREATE TRIGGER "sync_record_blockers_added" AFTER INSERT ON "TaskDependency"
  REFERENCING NEW TABLE AS "sync_rows" FOR EACH STATEMENT EXECUTE FUNCTION "sync_record_blockers_changed"();
CREATE TRIGGER "sync_record_blockers_removed" AFTER DELETE ON "TaskDependency"
  REFERENCING OLD TABLE AS "sync_rows" FOR EACH STATEMENT EXECUTE FUNCTION "sync_record_blockers_changed"();

-- A task that blocks others and moves to another project, or out of one: who sees it there can differ, and nobody sees a
-- blocker that they can't open.
CREATE FUNCTION "sync_record_blocker_moved"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO "SyncRecord" ("kind", "itemId", "userId", "projectId", "at")
  SELECT CASE WHEN t."parentId" IS NULL THEN 'task_details' ELSE 'subtask_details' END, t."id", t."userId", t."projectId", now() AT TIME ZONE 'utc'
  FROM "TaskDependency" d JOIN "Task" t ON t."id" = d."taskId"
  WHERE d."blockedById" = NEW."id" AND EXISTS (SELECT 1 FROM "User" u WHERE u."id" = t."userId");
  RETURN NULL;
END $$;
CREATE TRIGGER "sync_record_blocker_moved" AFTER UPDATE OF "projectId" ON "Task" FOR EACH ROW
  WHEN (OLD."projectId" IS DISTINCT FROM NEW."projectId") EXECUTE FUNCTION "sync_record_blocker_moved"();

-- Deleting a section, a goal or a note for good takes it off its tasks without moving their updatedAt. Anything else that
-- changes one of these moves it, and needs no record.
CREATE FUNCTION "sync_record_detail_lost"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM "User" u WHERE u."id" = NEW."userId") THEN
    INSERT INTO "SyncRecord" ("kind", "itemId", "userId", "projectId", "at")
    VALUES (CASE WHEN NEW."parentId" IS NULL THEN 'task_details' ELSE 'subtask_details' END, NEW."id", NEW."userId", NEW."projectId", now() AT TIME ZONE 'utc');
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER "sync_record_task_detail_lost" AFTER UPDATE OF "sectionId", "goalId", "noteId" ON "Task" FOR EACH ROW
  WHEN (NEW."updatedAt" = OLD."updatedAt" AND (
    (OLD."sectionId" IS NOT NULL AND NEW."sectionId" IS NULL)
    OR (OLD."goalId" IS NOT NULL AND NEW."goalId" IS NULL)
    OR (OLD."noteId" IS NOT NULL AND NEW."noteId" IS NULL)))
  EXECUTE FUNCTION "sync_record_detail_lost"();
