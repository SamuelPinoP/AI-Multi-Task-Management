-- Tasks that follow a connected repository's issues (#488): the project's switch, the task's link to the issue it follows,
-- and which issues became tasks already.
-- AlterTable
ALTER TABLE "Project" ADD COLUMN     "githubIssuesSince" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "TaskLink" ADD COLUMN     "follows" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "SyncedIssue" (
    "projectId" TEXT NOT NULL,
    "repositoryId" TEXT NOT NULL,
    "number" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SyncedIssue_pkey" PRIMARY KEY ("projectId","repositoryId","number")
);

-- AddForeignKey
ALTER TABLE "SyncedIssue" ADD CONSTRAINT "SyncedIssue_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;
