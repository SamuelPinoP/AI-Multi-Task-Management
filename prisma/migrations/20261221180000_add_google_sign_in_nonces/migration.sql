-- CreateTable
CREATE TABLE "GoogleSignInNonce" (
    "nonceHash" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "GoogleSignInNonce_pkey" PRIMARY KEY ("nonceHash")
);

-- CreateIndex
CREATE INDEX "GoogleSignInNonce_expiresAt_idx" ON "GoogleSignInNonce"("expiresAt");
