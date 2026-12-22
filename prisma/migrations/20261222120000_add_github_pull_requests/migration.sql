-- Pull requests on tasks (#283): what a task's link keeps of one, how far each project's sync with GitHub got, and the
-- project's two switches.
-- CreateEnum
CREATE TYPE "TaskLinkState" AS ENUM ('OPEN', 'DRAFT', 'MERGED', 'CLOSED');

-- AlterEnum
ALTER TYPE "TaskLinkKind" ADD VALUE 'PULL_REQUEST';
ALTER TYPE "TaskLinkKind" ADD VALUE 'ISSUE';

-- AlterTable
ALTER TABLE "Project" ADD COLUMN     "githubConnectedAt" TIMESTAMP(3),
ADD COLUMN     "githubFinishOnMerge" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "githubIssuesEtag" TEXT,
ADD COLUMN     "githubPullsEtag" TEXT,
ADD COLUMN     "githubStartOnOpen" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "githubSyncStartedAt" TIMESTAMP(3),
ADD COLUMN     "githubSyncedAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "TaskLink" ADD COLUMN     "author" TEXT,
ADD COLUMN     "changedAt" TIMESTAMP(3),
ADD COLUMN     "closes" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "number" INTEGER,
ADD COLUMN     "pasted" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "repositoryId" TEXT,
ADD COLUMN     "state" "TaskLinkState",
ADD COLUMN     "title" TEXT,
ADD COLUMN     "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

-- CreateIndex
CREATE INDEX "TaskLink_repositoryId_number_idx" ON "TaskLink"("repositoryId", "number");

-- CreateIndex
CREATE UNIQUE INDEX "TaskLink_taskId_repositoryId_number_key" ON "TaskLink"("taskId", "repositoryId", "number");

-- A task that leaves its project leaves the pull requests and issues of that project's repository behind: the people
-- where it goes may not be allowed to see a private one's titles. A trigger does it because tasks are moved by the task
-- page, the bulk bar, the AI, the Android app's sync and by deleting a project. Source links (#479) stay.
CREATE FUNCTION "task_link_task_moved"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM "TaskLink" WHERE "taskId" = NEW."id" AND "repositoryId" IS NOT NULL;
  RETURN NULL;
END $$;
CREATE TRIGGER "task_link_task_moved" AFTER UPDATE OF "projectId" ON "Task" FOR EACH ROW
  WHEN (OLD."projectId" IS NOT NULL AND OLD."projectId" IS DISTINCT FROM NEW."projectId") EXECUTE FUNCTION "task_link_task_moved"();
