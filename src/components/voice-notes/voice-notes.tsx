"use client";

import { useEffect, useEffectEvent, useState } from "react";
import { toast } from "@/components/ui/toaster";
import { type NewVoiceNote, OPEN_VOICE_NOTE_EVENT, openGuestSignup } from "@/lib/workspace-events";

const load = () => import("./recording-page");

/**
 * Gets the recording page's code before someone taps "Voice note", for whatever shows that button: it opens at once then,
 * and without a connection too. So does what writes the words, where this device does that (#802).
 */
export function useRecordingPageAhead() {
  useEffect(() => {
    load().catch(() => undefined);
    import("@/lib/voice-notes/words-from-sound").then(({ getWriterAhead }) => getWriterAhead()).catch(() => undefined);
  }, []);
}

/** Mounted by the app shell: the recording page (#784), over whatever page it's opened from (`openVoiceNote`). */
export function VoiceNotes({ isGuest }: { isGuest: boolean }) {
  const [shown, setShown] = useState<{ voiceNote: NewVoiceNote; byKeyboard: boolean; Page: Awaited<ReturnType<typeof load>>["RecordingPage"] } | null>(null);

  const open = useEffectEvent(async (voiceNote: NewVoiceNote) => {
    if (isGuest) return openGuestSignup("voice-notes");
    // Now, while the button that was pressed still has it.
    const byKeyboard = Boolean(document.activeElement?.matches("button:focus-visible"));
    try {
      const { RecordingPage } = await load();
      setShown({ voiceNote, byKeyboard, Page: RecordingPage });
    } catch {
      toast.error("The recording page didn't load. Check your connection, then try again.");
      voiceNote.onClosed(byKeyboard);
    }
  });
  useEffect(() => {
    const onOpen = (event: Event) => void open((event as CustomEvent<NewVoiceNote>).detail);
    window.addEventListener(OPEN_VOICE_NOTE_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_VOICE_NOTE_EVENT, onOpen);
  }, []);

  return shown ? <shown.Page voiceNote={shown.voiceNote} byKeyboard={shown.byKeyboard} onClose={() => setShown(null)} /> : null;
}
