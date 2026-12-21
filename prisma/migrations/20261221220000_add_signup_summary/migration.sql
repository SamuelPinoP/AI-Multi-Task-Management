-- The weekly sign-up summary (#699): which weeks were emailed to which admin address, so none goes out twice.
-- CreateTable
CREATE TABLE "SignupSummary" (
    "weekStart" TIMESTAMP(3) NOT NULL,
    "recipient" TEXT NOT NULL,
    "sentAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SignupSummary_pkey" PRIMARY KEY ("weekStart","recipient")
);
