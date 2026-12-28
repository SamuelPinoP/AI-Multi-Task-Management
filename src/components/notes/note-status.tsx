"use client";

import { Check } from "lucide-react";
import { SessionEndedText } from "@/components/session-ended-text";
import { cn } from "@/lib/cn";
import type { NoteView, SaveProblem } from "@/lib/note-saver";
import type { NoteEditor } from "./use-note-editor";

/** "" for a new note: it has nothing to save yet. */
const STATUS_WORDS: Record<NoteView["status"], string> = { new: "", saving: "Saving…", saved: "Saved", failed: "Not saved" };

/** Whether the note is saved, beside its buttons. */
export function NoteStatus({ status, badge = false, className }: { status: NoteView["status"]; badge?: boolean; className?: string }) {
  const failed = status === "failed";
  return (
    <span
      role="status"
      className={cn(
        badge
          ? ["rounded-full px-2.5 py-0.5 text-xs font-semibold empty:hidden", failed ? "bg-warning-soft text-warning" : "bg-canvas text-muted"]
          : ["flex shrink-0 items-center gap-1.25 text-[0.8125rem] leading-4.5", failed ? "font-[550] text-warning" : "text-muted"],
        className,
      )}
    >
      {status === "saved" && !badge ? <Check aria-hidden="true" className="h-3.75 w-3.75 text-success" strokeWidth={2.5} /> : null}
      {STATUS_WORDS[status]}
    </span>
  );
}

function ProblemText({ problem }: { problem: SaveProblem }) {
  switch (problem.kind) {
    case "empty":
      return "Add a title or some text before saving.";
    case "offline":
      return "No connection. What you typed is kept in this browser and saves when you reconnect.";
    case "session":
      return <SessionEndedText action="save it" />;
    case "refused":
      return problem.message;
  }
}

/** Why the note isn't saved, and that text this browser had kept came back (#619). Nothing while all is well. */
export function NoteNotices({ note, className }: { note: NoteEditor; className?: string }) {
  if (!note.problem && !note.restored) return null;
  return (
    <div className={cn("grid gap-1 text-sm", className)}>
      {note.problem ? (
        <p role="alert" className="text-warning">
          <ProblemText problem={note.problem} />
        </p>
      ) : null}
      {note.restored ? (
        <p className="flex flex-wrap items-center gap-x-2 text-muted">
          Restored changes that weren&rsquo;t saved.
          <button type="button" onClick={note.discardRestored} className="font-semibold text-accent underline-offset-2 hover:underline">
            Discard
          </button>
        </p>
      ) : null}
    </div>
  );
}
