-- A voice note's recording (#783): a file on a note, marked with how long it is and what became of its words. The files that
-- are there already have neither, which is how a file that isn't a recording stays.
-- CreateEnum
CREATE TYPE "RecordingWords" AS ENUM ('PENDING', 'NONE_HEARD', 'WRITTEN');

-- AlterTable
ALTER TABLE "Attachment" ADD COLUMN     "recordingSeconds" INTEGER,
ADD COLUMN     "recordingWords" "RecordingWords";

-- A recording has both, and any other file neither. Prisma can't say so in the schema.
ALTER TABLE "Attachment" ADD CONSTRAINT "Attachment_recording_whole" CHECK (num_nonnulls("recordingSeconds", "recordingWords") IN (0, 2));
