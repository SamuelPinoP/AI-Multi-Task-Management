// The recordings made in this browser (#784): what the notes on the page show of them until the page has AI Multi's copy,
// and the sending of those that AI Multi doesn't have yet. The app shell loads it on any page while there's one to send
// (on-every-page.ts in @/lib/attachments).
import { useEffect, useSyncExternalStore } from "react";
import { attachFile, deleteAttachment, sayRecordingWords } from "@/lib/attachments/client";
import type { AttachmentView } from "@/lib/attachments/core";
import { lastCheckIn } from "@/lib/attachments/last-check-in";
import { recordingType, type RecordingWords } from "@/lib/attachments/recordings";
import { makeNote, sendNote, until } from "@/lib/open-notes";
import { getPageUserId } from "@/lib/page-user";
import { VOICE_NOTE } from "@/lib/voice-notes/core";
import { changeKept, dropKept, keepRecording, keptRecordings, type KeptRecording } from "@/lib/voice-notes/kept-recordings";
import { sendRecording, type SendRecordingIo } from "@/lib/voice-notes/send-recording";
import { dropWords, writeWaitingWords } from "@/lib/voice-notes/words-from-sound";

export type RecordingHere = {
  noteId: string;
  /** As its note shows it. AI Multi's own once it has it. */
  attachment: AttachmentView;
  /** Plays it. It stays the same when AI Multi gets the recording, so that what plays goes on. */
  url: string;
  /** Its last words are still coming; or speech recognition stopped before the recording did, and some or all are missing. */
  words: "coming" | "some-missing" | "missing" | null;
  /** What was said before it, and what the note has of that and its words together, for whoever writes them from the sound (#802). */
  before: string;
  partly: string;
  /** AI Multi has it, or says why it doesn't take it. */
  sent: boolean;
  refusal: string | null;
  /** It couldn't be sent yet, as without a connection. */
  isWaiting: boolean;
};

const NONE: readonly RecordingHere[] = [];
let here = NONE;
const listeners = new Set<() => void>();

function show(next: readonly RecordingHere[]) {
  here = next;
  for (const listener of [...listeners]) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

const find = (id: string) => here.find(({ attachment }) => attachment.id === id);

function change(id: string, part: Partial<RecordingHere>) {
  show(here.map((recording) => (recording.attachment.id === id ? { ...recording, ...part } : recording)));
}

function hide(id: string) {
  const recording = find(id);
  if (!recording) return;
  show(here.filter((other) => other !== recording));
  URL.revokeObjectURL(recording.url);
}

function asShown({ id, noteId, name, sound, seconds, madeAt, words, refusal }: KeptRecording): RecordingHere {
  return {
    noteId,
    attachment: {
      ...{ id, name, type: recordingType(name) ?? "", size: sound.size, checksum: "", previewType: null, createdAt: madeAt },
      ...{ recordingSeconds: seconds, recordingWords: words, user: { id: getPageUserId() ?? "", name: null } },
    },
    url: URL.createObjectURL(sound),
    words: null,
    before: "",
    partly: "",
    sent: false,
    refusal,
    isWaiting: false,
  };
}

let read = false;

/** Shows the ones that an earlier page left here. */
async function readKept() {
  if (read || lastCheckIn().recordings === 0) return;
  read = true;
  const kept = await keptRecordings();
  show([...here, ...kept.filter(({ id }) => !find(id)).map(asShown)]);
}

/** The recordings made here that a note on the page may not have from AI Multi yet. */
export function useRecordingsHere() {
  useEffect(() => {
    readKept().catch((error: unknown) => console.error("Reading the recordings kept here failed:", error));
  }, []);
  return useSyncExternalStore(subscribe, () => here, () => NONE);
}

/** Runs something with a recording that one tab at a time does. */
const lockOf = (id: string) => `ai-multi-recording:${id}`;

/** Says what became of a new recording's words. Those there are, are in the note's text by now. */
export type WordsAreIn = (what: { words: RecordingWords; missing: "some-missing" | "missing" | null; before: string; partly: string }) => Promise<void>;

/**
 * Keeps a new recording in this browser and shows it on its note. Rejects when there's no room. It's sent once what this
 * resolves with has said what became of its words, and that resolves once AI Multi has it, or won't get it from this page.
 */
export function addRecording(recording: Omit<KeptRecording, "words" | "refusal">) {
  const { id } = recording;
  const kept: KeptRecording = { ...recording, words: "PENDING", refusal: null };
  show([...here, { ...asShown(kept), words: "coming" }]);
  return new Promise<WordsAreIn>((resolve, reject) => {
    // No other tab sends it before that.
    void navigator.locks
      .request(lockOf(id), async () => {
        await keepRecording(kept);
        await new Promise<void>((done) => {
          resolve(async ({ words, missing, before, partly }) => {
            await changeKept(id, { words }).finally(done);
            const shown = find(id);
            if (shown) change(id, { words: missing, before, partly, attachment: { ...shown.attachment, recordingWords: words } });
            await until(() => {
              const now = find(id);
              return !now || now.sent || now.refusal !== null;
            }, subscribe);
          });
        });
      })
      .then(sendRecordings, (error: unknown) => {
        hide(id);
        reject(error);
      });
  });
}

const io: SendRecordingIo<{ attachment: AttachmentView }> = {
  sendNote,
  makeNote: ({ noteId, newIn }) => makeNote(noteId, VOICE_NOTE, newIn ?? ""),
  noteIsMade: (id) => changeKept(id, { newIn: null }),
  attach: ({ id, noteId, name, sound, seconds, words, madeAt }) => attachFile(id, { kind: "note", id: noteId }, new File([sound], name), { seconds, words, madeAt }),
};

/** Says what became of a recording's words once they were written from its sound. Of one that AI Multi doesn't have yet, it goes along. */
export async function sayWordsAre(id: string, words: RecordingWords) {
  // Not while it's on its way, with what was said of them before.
  await navigator.locks.request(lockOf(id), async () => {
    if (!(await changeKept(id, { words }))) await sayRecordingWords(id, words);
  });
  const shown = find(id);
  if (shown) change(id, { words: null, attachment: { ...shown.attachment, recordingWords: words } });
}

/** After failures one after another. */
const RETRY_MS = [5_000, 20_000, 60_000, 5 * 60_000];
let failures = 0;
let timer: ReturnType<typeof setTimeout> | undefined;
let sending: Promise<void> = Promise.resolve();

/** Sends what AI Multi doesn't have yet, the oldest first. */
export function sendRecordings() {
  clearTimeout(timer);
  sending = sending.then(sendAll).catch((error: unknown) => console.error("Sending recordings failed:", error));
}

async function sendAll() {
  let again = false;
  for (const { id } of await keptRecordings()) {
    // Another tab may be at it, or its last words still coming: whoever has it sends it.
    await navigator.locks.request(lockOf(id), { ifAvailable: true }, async (lock) => {
      const recording = lock && (await changeKept(id));
      if (!recording || recording.refusal !== null) return;
      const result = await sendRecording(recording, io, Date.now());
      if (result.is === "attached") {
        await dropKept(id);
        change(id, { attachment: result.answer.attachment, sent: true, isWaiting: false });
      } else if (result.is === "refused") {
        await changeKept(id, { refusal: result.why });
        change(id, { refusal: result.why, isWaiting: false });
      } else if (result.is === "over") {
        await dropKept(id);
        hide(id);
      } else {
        change(id, { isWaiting: true });
        again ||= result.soon;
      }
    });
  }
  failures = again ? failures + 1 : 0;
  if (again) timer = setTimeout(sendRecordings, RETRY_MS[Math.min(failures, RETRY_MS.length) - 1]);
  // Words can wait for AI Multi to have the note.
  writeWaitingWords();
}

/** Deletes a recording for everyone. Its words stay in the note. */
export async function deleteRecording(id: string) {
  dropWords(id);
  const recording = find(id);
  if (!recording || recording.sent) {
    await deleteAttachment(id);
    hide(id);
    return;
  }
  hide(id);
  // Once it's not on its way. An answer that got lost can have left it on the note all the same.
  await navigator.locks.request(lockOf(id), async () => {
    await dropKept(id);
    await deleteAttachment(id).catch(() => undefined);
  });
}

/** Someone deleted a note that AI Multi never got: its recordings go with it. */
export function deleteRecordingsOf(noteId: string) {
  return Promise.all(here.filter((recording) => recording.noteId === noteId && !recording.sent).map(({ attachment }) => deleteRecording(attachment.id)));
}

/** A recording that was sent from here isn't here any more: someone deleted it for everyone. */
export const forgetRecording = hide;
