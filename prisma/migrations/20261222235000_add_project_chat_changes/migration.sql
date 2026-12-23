-- CreateTable
CREATE TABLE "ProjectChatChange" (
    "projectId" TEXT NOT NULL,
    "id" BIGSERIAL NOT NULL,
    "messageId" TEXT,
    "at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ProjectChatChange_pkey" PRIMARY KEY ("projectId","id")
);

-- CreateIndex
CREATE INDEX "ProjectChatChange_messageId_idx" ON "ProjectChatChange"("messageId");

-- What changed in the project chats, for the Android app (#746): each message added, edited, pinned or deleted,
-- whichever code or cascade does it. It only adds rows to "ProjectChatChange", and none for a project that's being
-- deleted, whose chat goes with it.
--
-- A phone asks for the rows after the last id it saw, so a row must never appear behind that id. Ids are handed out
-- before a transaction commits, and two could commit the other way around, so each change first takes its chat's turn
-- (a lock that ends with its transaction, after its rows are in sight) and only then its id. The turns are taken in
-- one order, so two transactions that change several chats never wait for each other. 746 keeps these locks apart
-- from any others.
CREATE FUNCTION "project_chat_changed"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  turn integer;
BEGIN
  FOR turn IN
    SELECT DISTINCT hashtext(p."id") FROM "chat_rows" r JOIN "Project" p ON p."id" = r."projectId" ORDER BY 1
  LOOP
    PERFORM pg_advisory_xact_lock(746, turn);
  END LOOP;
  INSERT INTO "ProjectChatChange" ("projectId", "messageId", "at")
  SELECT r."projectId", r."id", now() AT TIME ZONE 'utc' FROM "chat_rows" r
  WHERE EXISTS (SELECT 1 FROM "Project" p WHERE p."id" = r."projectId");
  RETURN NULL;
END $$;
CREATE TRIGGER "project_chat_message_added" AFTER INSERT ON "ProjectComment"
  REFERENCING NEW TABLE AS "chat_rows" FOR EACH STATEMENT EXECUTE FUNCTION "project_chat_changed"();
CREATE TRIGGER "project_chat_message_changed" AFTER UPDATE ON "ProjectComment"
  REFERENCING NEW TABLE AS "chat_rows" FOR EACH STATEMENT EXECUTE FUNCTION "project_chat_changed"();
CREATE TRIGGER "project_chat_message_deleted" AFTER DELETE ON "ProjectComment"
  REFERENCING OLD TABLE AS "chat_rows" FOR EACH STATEMENT EXECUTE FUNCTION "project_chat_changed"();
