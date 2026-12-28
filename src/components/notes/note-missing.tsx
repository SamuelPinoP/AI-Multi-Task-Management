"use client";

import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { useHydrated } from "@/lib/use-hydrated";
import { useWideScreen } from "@/lib/use-wide-screen";
import { NotePageFrame } from "./note-page";

const TITLE = "Note not found";
const REASON = "It may have moved to the Trash, or you may no longer have access to its project.";
const linkClass = "mx-auto mt-2 text-sm font-semibold text-accent underline underline-offset-4";

/** Where a note would be that the address asks for and nobody has: after a look for it, which is quick. */
export function NoteMissing({ looking, onBack, onList }: {
  looking: boolean;
  /** To where the note was opened, as from a task. */
  onBack: () => void;
  /** To the list, wherever it was opened. */
  onList: () => void;
}) {
  const ready = useHydrated();
  const wide = useWideScreen();

  if (ready && wide) {
    return (
      <Sheet open onOpenChange={(open) => !open && onList()}>
        <SheetContent className="max-w-2xl content-center text-center">
          <SheetTitle className={looking ? "sr-only" : "mt-16"}>{looking ? "Loading the note" : TITLE}</SheetTitle>
          <SheetDescription className={looking ? "sr-only" : undefined}>{looking ? "One moment." : REASON}</SheetDescription>
          {looking ? null : (
            <button type="button" onClick={onList} className={linkClass}>
              Back to Notes
            </button>
          )}
        </SheetContent>
      </Sheet>
    );
  }
  return (
    <NotePageFrame overList onBack={onBack}>
      <div className="grid content-start gap-2 px-6 py-16 text-center" aria-busy={looking}>
        <h1 className={looking ? "sr-only" : "text-title"}>{looking ? "Loading the note" : TITLE}</h1>
        {looking ? null : (
          <>
            <p className="text-sm text-muted">{REASON}</p>
            <button type="button" onClick={onList} className={linkClass}>
              Back to Notes
            </button>
          </>
        )}
      </div>
    </NotePageFrame>
  );
}
