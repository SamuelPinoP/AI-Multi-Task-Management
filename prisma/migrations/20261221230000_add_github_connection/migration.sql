-- AlterTable
ALTER TABLE "Project" ADD COLUMN     "githubInstallationId" TEXT,
ADD COLUMN     "githubRepositoryId" TEXT;

-- AlterTable
ALTER TABLE "User" ADD COLUMN     "githubUsername" TEXT;

-- CreateTable
CREATE TABLE "GithubRepositoryList" (
    "userId" TEXT NOT NULL,
    "repositories" JSONB NOT NULL,
    "truncated" BOOLEAN NOT NULL DEFAULT false,
    "expiresAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "GithubRepositoryList_pkey" PRIMARY KEY ("userId")
);

-- CreateIndex
CREATE INDEX "GithubRepositoryList_expiresAt_idx" ON "GithubRepositoryList"("expiresAt");

-- AddForeignKey
ALTER TABLE "GithubRepositoryList" ADD CONSTRAINT "GithubRepositoryList_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
