-- A task for each check that fails on a connected repository's default branch (#491): the last failure of each workflow that
-- a project offered one for, with what became of it, and what a sync needs to ask GitHub for the branch's latest runs.
-- CreateEnum
CREATE TYPE "FailingCheckState" AS ENUM ('OFFERED', 'CREATED', 'DISMISSED', 'PASSED');

-- AlterTable
ALTER TABLE "Project" ADD COLUMN     "githubDefaultBranch" TEXT,
ADD COLUMN     "githubRunsEtag" TEXT;

-- CreateTable
CREATE TABLE "FailingCheck" (
    "projectId" TEXT NOT NULL,
    "workflowId" TEXT NOT NULL,
    "runId" TEXT NOT NULL,
    "runNumber" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "branch" TEXT NOT NULL,
    "commitSha" TEXT NOT NULL,
    "commitTitle" TEXT NOT NULL,
    "failedAt" TIMESTAMP(3) NOT NULL,
    "state" "FailingCheckState" NOT NULL DEFAULT 'OFFERED',
    "taskId" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FailingCheck_pkey" PRIMARY KEY ("projectId","workflowId")
);

-- CreateIndex
CREATE INDEX "FailingCheck_taskId_idx" ON "FailingCheck"("taskId");

-- AddForeignKey
ALTER TABLE "FailingCheck" ADD CONSTRAINT "FailingCheck_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FailingCheck" ADD CONSTRAINT "FailingCheck_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES "Task"("id") ON DELETE SET NULL ON UPDATE CASCADE;
