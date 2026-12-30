"use client";

import { AudioLines, Paperclip } from "lucide-react";
import { useUserTimeZone } from "@/components/user-time-zone";
import type { AttachmentView } from "@/lib/attachments/core";
import { formatDuration } from "@/lib/attachments/display";
import { cn } from "@/lib/cn";
import { relativeTime } from "@/lib/home-summary";
import { editedWords, listedAs, UNTITLED_NOTE } from "@/lib/note-page";
import { projectColor } from "@/lib/project-color";
import { spokenDuration } from "@/lib/voice-notes/core";
import type { Note } from "./use-note-editor";

/** A note in the list. */
export type ListedNote = Pick<Note, "id" | "title" | "content" | "project"> & {
  updatedAt: string | null;
  /** Its recordings (#784), and whether the last words of one are still to come. */
  recordings: readonly AttachmentView[];
  isWriting: boolean;
  /** How many other files it has. */
  files: number;
  /** What of it the server doesn't have (#619): opening it brings that back. */
  saving: boolean;
  unsaved: boolean;
};

function agoWords(updatedAt: string, now: Date) {
  const ago = relativeTime(new Date(updatedAt), now);
  return ago === "now" ? "just now" : `${ago} ago`;
}

const chipClass = "inline-flex h-6 shrink-0 items-center gap-1 rounded-lg border border-line px-2 text-[0.75rem] font-[550]";

/** One note of the list: its name, the first lines, and when it was edited. The whole card opens it. */
export function NoteCard({ note, open, wide, onOpen }: { note: ListedNote; open: boolean; wide: boolean; onOpen: () => void }) {
  const timeZone = useUserTimeZone();
  const { files, recordings } = note;
  const { name, text } = listedAs(note, recordings.length > 0);
  const body = text || (note.isWriting ? "Writing the words…" : "");
  const seconds = recordings.reduce((sum, { recordingSeconds }) => sum + (recordingSeconds ?? 0), 0);
  const now = new Date();

  return (
    <div
      className={cn(
        "relative flex h-full w-full flex-col rounded-2xl border bg-surface px-4 pb-3.5 pt-3.25 shadow-card transition-colors hover:border-zinc-300 dark:hover:border-zinc-700 lg:rounded-xl lg:p-4",
        open ? "border-accent" : "border-line",
      )}
    >
      {/* The name is the button's whole label; its ::after covers the card, so the whole card opens the note. */}
      <button
        type="button"
        onClick={onOpen}
        className="text-left after:absolute after:inset-0 after:rounded-2xl focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-accent lg:after:rounded-xl"
      >
        <span
          className={cn(
            "line-clamp-2 text-base font-semibold leading-5.5 tracking-[-0.01em] wrap-anywhere lg:text-[0.9375rem] lg:leading-normal lg:tracking-normal",
            name === UNTITLED_NOTE && "text-muted",
          )}
        >
          {name}
        </span>
      </button>
      {body ? <span className="mt-0.75 line-clamp-2 whitespace-pre-line text-sm leading-5 text-muted wrap-anywhere lg:mt-1.5 lg:line-clamp-4">{body}</span> : null}
      <span className="mt-auto flex items-center gap-x-2 pt-2.5 text-xs text-muted max-lg:leading-5.5 lg:flex-wrap lg:gap-x-3 lg:gap-y-1 lg:pt-3">
        {note.project ? (
          <span className="inline-flex min-w-0 items-center gap-1.25 lg:gap-1.5">
            <span aria-hidden="true" className="h-2 w-2 shrink-0 rounded-full lg:rounded-[3px]" style={{ backgroundColor: projectColor(note.project) }} />
            <span className="truncate">{note.project.name}</span>
          </span>
        ) : null}
        {note.unsaved ? <span className="shrink-0 font-semibold text-warning">Unsaved changes</span> : null}
        {wide && recordings.length ? (
          <span className="inline-flex items-center gap-1">
            <AudioLines aria-hidden="true" className="h-3 w-3" />
            <Length seconds={seconds} />
          </span>
        ) : null}
        {wide && files ? (
          <span className="inline-flex items-center gap-1">
            <Paperclip aria-hidden="true" className="h-3 w-3" />
            {files}
            <span className="sr-only"> attachment{files === 1 ? "" : "s"}</span>
          </span>
        ) : null}
        {note.saving && !note.updatedAt ? <span className="shrink-0">Saving…</span> : null}
        {note.updatedAt ? <span className="shrink-0">Edited {wide ? agoWords(note.updatedAt, now) : editedWords(note.updatedAt, now, timeZone)}</span> : null}
        {!wide && (files || recordings.length) ? (
          <span className="ml-auto flex shrink-0 gap-1.5">
            {files ? (
              <span className={chipClass}>
                <Paperclip aria-hidden="true" className="h-3.25 w-3.25" />
                {files} file{files === 1 ? "" : "s"}
              </span>
            ) : null}
            {recordings.length ? (
              <span className={chipClass}>
                <AudioLines aria-hidden="true" className="h-3.25 w-3.25" />
                <Length seconds={seconds} />
              </span>
            ) : null}
          </span>
        ) : null}
      </span>
    </div>
  );
}

/** How long a note's recordings are. */
function Length({ seconds }: { seconds: number }) {
  return (
    <>
      <span className="sr-only">Voice note, {spokenDuration(seconds)}</span>
      <span aria-hidden="true">{formatDuration(seconds)}</span>
    </>
  );
}
