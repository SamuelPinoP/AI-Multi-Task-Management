-- Push messages to the Android app (#689): where each phone's go, kept with its connection.
-- CreateTable
CREATE TABLE "PhonePush" (
    "grantId" TEXT NOT NULL,
    "address" TEXT NOT NULL,
    "sentAt" TIMESTAMPTZ(3),
    "pendingSince" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PhonePush_pkey" PRIMARY KEY ("grantId")
);

-- CreateIndex
CREATE UNIQUE INDEX "PhonePush_address_key" ON "PhonePush"("address");

-- AddForeignKey
ALTER TABLE "PhonePush" ADD CONSTRAINT "PhonePush_grantId_fkey" FOREIGN KEY ("grantId") REFERENCES "McpGrant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
