-- CreateTable
CREATE TABLE "SyncRecord" (
    "id" BIGSERIAL NOT NULL,
    "kind" TEXT NOT NULL,
    "itemId" TEXT NOT NULL,
    "userId" TEXT,
    "projectId" TEXT,
    "at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SyncRecord_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "SyncRecord_userId_at_idx" ON "SyncRecord"("userId", "at");

-- CreateIndex
CREATE INDEX "SyncRecord_projectId_at_idx" ON "SyncRecord"("projectId", "at");

-- CreateIndex
CREATE INDEX "SyncRecord_at_idx" ON "SyncRecord"("at");

-- CreateIndex
CREATE INDEX "Event_userId_updatedAt_idx" ON "Event"("userId", "updatedAt");

-- CreateIndex
CREATE INDEX "Event_projectId_updatedAt_idx" ON "Event"("projectId", "updatedAt");

-- CreateIndex
CREATE INDEX "Note_userId_updatedAt_idx" ON "Note"("userId", "updatedAt");

-- CreateIndex
CREATE INDEX "Note_projectId_updatedAt_idx" ON "Note"("projectId", "updatedAt");

-- CreateIndex
CREATE INDEX "Task_userId_updatedAt_idx" ON "Task"("userId", "updatedAt");

-- CreateIndex
CREATE INDEX "Task_projectId_updatedAt_idx" ON "Task"("projectId", "updatedAt");

-- Sync with the Android app (#688). A row's updatedAt shows most changes; these triggers record the rest in
-- "SyncRecord", whichever code or cascade makes them: rows deleted for good, items moved out of a project, a
-- task's labels changing, and someone's access to a project changing. They only add rows to "SyncRecord". Rows
-- nobody could read are left out where a trigger can tell: those of a deleted account's own items.

-- Tasks, notes and events deleted for good: their owner and their project's people hear of it. Subtasks don't sync.
CREATE FUNCTION "sync_record_task_deleted"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO "SyncRecord" ("kind", "itemId", "userId", "projectId", "at")
  SELECT 'task', o."id", o."userId", o."projectId", now() AT TIME ZONE 'utc' FROM "sync_old" o
  WHERE o."parentId" IS NULL
    AND (EXISTS (SELECT 1 FROM "User" u WHERE u."id" = o."userId") OR EXISTS (SELECT 1 FROM "Project" p WHERE p."id" = o."projectId"));
  RETURN NULL;
END $$;
CREATE TRIGGER "sync_record_task_deleted" AFTER DELETE ON "Task"
  REFERENCING OLD TABLE AS "sync_old" FOR EACH STATEMENT EXECUTE FUNCTION "sync_record_task_deleted"();

-- Notes and events: the same, by kind.
CREATE FUNCTION "sync_record_item_deleted"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO "SyncRecord" ("kind", "itemId", "userId", "projectId", "at")
  SELECT TG_ARGV[0], o."id", o."userId", o."projectId", now() AT TIME ZONE 'utc' FROM "sync_old" o
  WHERE EXISTS (SELECT 1 FROM "User" u WHERE u."id" = o."userId") OR EXISTS (SELECT 1 FROM "Project" p WHERE p."id" = o."projectId");
  RETURN NULL;
END $$;
CREATE TRIGGER "sync_record_note_deleted" AFTER DELETE ON "Note"
  REFERENCING OLD TABLE AS "sync_old" FOR EACH STATEMENT EXECUTE FUNCTION "sync_record_item_deleted"('note');
CREATE TRIGGER "sync_record_event_deleted" AFTER DELETE ON "Event"
  REFERENCING OLD TABLE AS "sync_old" FOR EACH STATEMENT EXECUTE FUNCTION "sync_record_item_deleted"('event');

-- Labels deleted: a person's own one's owner, or the project's people. A deleted project's labels go with it, and
-- its people read everything again (below).
CREATE FUNCTION "sync_record_label_deleted"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO "SyncRecord" ("kind", "itemId", "userId", "projectId", "at")
  SELECT 'label', o."id", o."userId", o."projectId", now() AT TIME ZONE 'utc' FROM "sync_old" o
  WHERE EXISTS (SELECT 1 FROM "User" u WHERE u."id" = o."userId") OR EXISTS (SELECT 1 FROM "Project" p WHERE p."id" = o."projectId");
  RETURN NULL;
END $$;
CREATE TRIGGER "sync_record_label_deleted" AFTER DELETE ON "Label"
  REFERENCING OLD TABLE AS "sync_old" FOR EACH STATEMENT EXECUTE FUNCTION "sync_record_label_deleted"();

-- An item that leaves a project, also when deleting the project leaves it without one, which doesn't move its
-- updatedAt: the old project's people may not see it any more, and its owner sees the change.
CREATE FUNCTION "sync_record_moved"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM "User" u WHERE u."id" = NEW."userId") THEN
    INSERT INTO "SyncRecord" ("kind", "itemId", "userId", "projectId", "at")
    VALUES (TG_ARGV[0], NEW."id", NEW."userId", OLD."projectId", now() AT TIME ZONE 'utc');
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER "sync_record_task_moved" AFTER UPDATE OF "projectId" ON "Task" FOR EACH ROW
  WHEN (OLD."projectId" IS NOT NULL AND OLD."projectId" IS DISTINCT FROM NEW."projectId" AND NEW."parentId" IS NULL)
  EXECUTE FUNCTION "sync_record_moved"('task');
CREATE TRIGGER "sync_record_note_moved" AFTER UPDATE OF "projectId" ON "Note" FOR EACH ROW
  WHEN (OLD."projectId" IS NOT NULL AND OLD."projectId" IS DISTINCT FROM NEW."projectId")
  EXECUTE FUNCTION "sync_record_moved"('note');
CREATE TRIGGER "sync_record_event_moved" AFTER UPDATE OF "projectId" ON "Event" FOR EACH ROW
  WHEN (OLD."projectId" IS NOT NULL AND OLD."projectId" IS DISTINCT FROM NEW."projectId")
  EXECUTE FUNCTION "sync_record_moved"('event');

-- A task's labels changing, also when deleting a label takes it off its tasks: that doesn't touch the task's row.
-- Tasks deleted in the same statement are gone already, and have records of their own.
CREATE FUNCTION "sync_record_labels_changed"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO "SyncRecord" ("kind", "itemId", "userId", "projectId", "at")
  SELECT 'task', t."id", t."userId", t."projectId", now() AT TIME ZONE 'utc'
  FROM "Task" t WHERE t."parentId" IS NULL AND t."id" IN (SELECT "taskId" FROM "sync_rows")
    AND EXISTS (SELECT 1 FROM "User" u WHERE u."id" = t."userId");
  RETURN NULL;
END $$;
CREATE TRIGGER "sync_record_labels_added" AFTER INSERT ON "TaskLabel"
  REFERENCING NEW TABLE AS "sync_rows" FOR EACH STATEMENT EXECUTE FUNCTION "sync_record_labels_changed"();
CREATE TRIGGER "sync_record_labels_removed" AFTER DELETE ON "TaskLabel"
  REFERENCING OLD TABLE AS "sync_rows" FOR EACH STATEMENT EXECUTE FUNCTION "sync_record_labels_changed"();

-- Someone joining or leaving a project, also when it's deleted: what they can see changed, and their phone reads
-- everything again.
CREATE FUNCTION "sync_record_members_changed"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO "SyncRecord" ("kind", "itemId", "userId", "projectId", "at")
  SELECT 'access', r."projectId", r."userId", NULL, now() AT TIME ZONE 'utc' FROM "sync_rows" r
  WHERE EXISTS (SELECT 1 FROM "User" u WHERE u."id" = r."userId");
  RETURN NULL;
END $$;
CREATE TRIGGER "sync_record_member_added" AFTER INSERT ON "ProjectMember"
  REFERENCING NEW TABLE AS "sync_rows" FOR EACH STATEMENT EXECUTE FUNCTION "sync_record_members_changed"();
CREATE TRIGGER "sync_record_member_removed" AFTER DELETE ON "ProjectMember"
  REFERENCING OLD TABLE AS "sync_rows" FOR EACH STATEMENT EXECUTE FUNCTION "sync_record_members_changed"();

-- A member row that changes hands (an invitation taken up by its account): both people. A function of its own
-- for each table, because a plpgsql statement that names a column the table lacks fails even in a branch not taken.
CREATE FUNCTION "sync_record_member_moved"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO "SyncRecord" ("kind", "itemId", "userId", "projectId", "at")
  SELECT 'access', NEW."projectId", person, NULL, now() AT TIME ZONE 'utc'
  FROM unnest(ARRAY[OLD."userId", NEW."userId"]) AS person
  WHERE EXISTS (SELECT 1 FROM "User" u WHERE u."id" = person);
  RETURN NULL;
END $$;
CREATE TRIGGER "sync_record_member_moved" AFTER UPDATE OF "userId" ON "ProjectMember" FOR EACH ROW
  WHEN (OLD."userId" IS DISTINCT FROM NEW."userId") EXECUTE FUNCTION "sync_record_member_moved"();

-- A project that changes owner: both people.
CREATE FUNCTION "sync_record_owner_moved"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO "SyncRecord" ("kind", "itemId", "userId", "projectId", "at")
  SELECT 'access', NEW."id", person, NULL, now() AT TIME ZONE 'utc'
  FROM unnest(ARRAY[OLD."userId", NEW."userId"]) AS person
  WHERE EXISTS (SELECT 1 FROM "User" u WHERE u."id" = person);
  RETURN NULL;
END $$;
CREATE TRIGGER "sync_record_owner_moved" AFTER UPDATE OF "userId" ON "Project" FOR EACH ROW
  WHEN (OLD."userId" IS DISTINCT FROM NEW."userId") EXECUTE FUNCTION "sync_record_owner_moved"();

-- A project deleted: its owner loses it too (its members' rows go with it, which records theirs).
CREATE FUNCTION "sync_record_project_deleted"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO "SyncRecord" ("kind", "itemId", "userId", "projectId", "at")
  SELECT 'access', o."id", o."userId", NULL, now() AT TIME ZONE 'utc' FROM "sync_old" o
  WHERE EXISTS (SELECT 1 FROM "User" u WHERE u."id" = o."userId");
  RETURN NULL;
END $$;
CREATE TRIGGER "sync_record_project_deleted" AFTER DELETE ON "Project"
  REFERENCING OLD TABLE AS "sync_old" FOR EACH STATEMENT EXECUTE FUNCTION "sync_record_project_deleted"();
