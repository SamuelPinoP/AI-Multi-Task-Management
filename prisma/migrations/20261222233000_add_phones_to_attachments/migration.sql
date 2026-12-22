-- AlterTable
ALTER TABLE "Device" ADD COLUMN "grantId" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "Device_grantId_key" ON "Device"("grantId");

-- AddForeignKey
ALTER TABLE "Device" ADD CONSTRAINT "Device_grantId_fkey" FOREIGN KEY ("grantId") REFERENCES "McpGrant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Sync with the Android app (#748): files on tasks and notes. Attaching one moves the item's updatedAt, and so does
-- deleting one on the website or the phone, but a cascade doesn't: deleting an account takes what that person attached
-- to other people's items. So the database records files that are deleted, whichever code or cascade does it, under
-- kinds of their own, which only app versions that know files read (src/lib/mobile/sync-server.ts). An item deleted with
-- its files is gone by then, and has the record of its own deletion.
CREATE FUNCTION "sync_record_files_deleted"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO "SyncRecord" ("kind", "itemId", "userId", "projectId", "at")
  SELECT 'note_files', n."id", n."userId", n."projectId", now() AT TIME ZONE 'utc'
  FROM "Note" n WHERE n."id" IN (SELECT "noteId" FROM "sync_old")
  UNION ALL
  SELECT CASE WHEN t."parentId" IS NULL THEN 'task_files' ELSE 'subtask_files' END, t."id", t."userId", t."projectId", now() AT TIME ZONE 'utc'
  FROM "Task" t WHERE t."id" IN (SELECT "taskId" FROM "sync_old");
  RETURN NULL;
END $$;
CREATE TRIGGER "sync_record_files_deleted" AFTER DELETE ON "Attachment"
  REFERENCING OLD TABLE AS "sync_old" FOR EACH STATEMENT EXECUTE FUNCTION "sync_record_files_deleted"();
