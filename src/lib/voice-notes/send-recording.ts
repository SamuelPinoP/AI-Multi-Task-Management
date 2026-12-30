// Kept free of browser globals so it can be unit tested with plain Node.
import type { NoteSent } from "@/lib/open-notes";
import type { KeptRecording } from "@/lib/voice-notes/kept-recordings";

/** A recording whose note doesn't come back goes after a month, as a note in the Trash does. */
export const KEPT_FOR_MS = 30 * 24 * 60 * 60 * 1000;

export type SendRecordingIo<Answer> = {
  /** Sends what this browser has of the note that isn't saved yet. */
  sendNote: (noteId: string) => Promise<NoteSent>;
  /** Makes the note of a recording that has no words. */
  makeNote: (recording: KeptRecording) => Promise<NoteSent>;
  /** The note isn't new any more. */
  noteIsMade: (id: string) => Promise<unknown>;
  /** Rejects with the request's `status`, 0 when there was no answer, and with words for the person. */
  attach: (recording: KeptRecording) => Promise<Answer>;
};

/**
 * What became of a recording: AI Multi has it, or it doesn't take it and says why, or it's sent again later. That's worth
 * trying `soon` when the connection was the reason. When it's `over`, its note is gone for good.
 */
export type Sending<Answer> = { is: "attached"; answer: Answer } | { is: "refused"; why: string } | { is: "later"; soon: boolean } | { is: "over" };

/** Attaches a recording to its note (#784), whose text goes first: AI Multi may not have the note, and the words are in it. */
export async function sendRecording<Answer>(recording: KeptRecording, io: SendRecordingIo<Answer>, now: number): Promise<Sending<Answer>> {
  /** Null when AI Multi has no such note. */
  async function attach(): Promise<Sending<Answer> | null> {
    try {
      return { is: "attached", answer: await io.attach(recording) };
    } catch (error) {
      const { status = 0, message } = error as { status?: number; message: string };
      if (status === 404) return null;
      // The session ended: the next page after logging in sends it.
      if (status === 401) return { is: "later", soon: false };
      return status === 0 || status === 429 || status >= 500 ? { is: "later", soon: true } : { is: "refused", why: message };
    }
  }

  const note = await io.sendNote(recording.noteId);
  if (note === "offline" || note === "waits") return { is: "later", soon: note === "offline" };
  const isNew = recording.newIn !== null;
  if (isNew && note === "saved") await io.noteIsMade(recording.id);
  const sending = await attach();
  if (sending) return sending;

  if (isNew && note === "nothing") {
    // Nobody wrote anything in the new note, so nothing has made it yet.
    const made = await io.makeNote(recording);
    if (made !== "saved") return { is: "later", soon: made === "offline" };
    await io.noteIsMade(recording.id);
    return (await attach()) ?? { is: "later", soon: false };
  }
  // The note is in the Trash: the recording waits for it to come back.
  return now - Date.parse(recording.madeAt) > KEPT_FOR_MS ? { is: "over" } : { is: "later", soon: false };
}
