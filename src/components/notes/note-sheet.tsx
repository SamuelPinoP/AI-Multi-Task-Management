"use client";

import { AudioLines, ListPlus, Maximize2, Minimize2, SquareArrowOutUpRight, Trash2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Attachments } from "@/components/attachments/attachments";
import { DictateButton, DictationPanel, DictationStatus, useDictation } from "@/components/dictation";
import { uiButtonClass, uiPrimaryButtonClass } from "@/components/ui";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { NoteRecordings } from "@/components/voice-notes/note-recordings";
import { cn } from "@/lib/cn";
import { taskFromSelection } from "@/lib/note-links";
import { NoteLinksPanel } from "./note-links-panel";
import { NoteNotices, NoteStatus } from "./note-status";
import type { OpenNoteView } from "./open-note";

const controlClass =
  "min-w-0 rounded-lg border border-line bg-surface px-2.5 py-1.5 text-sm text-ink outline-none focus:border-accent focus:ring-2 focus:ring-accent/25";

const iconButtonClass = "grid h-8 w-8 place-items-center rounded-lg text-muted hover:bg-surface-hover hover:text-ink";

/**
 * A note beside the list, on a computer. "Open as page" gives it the whole page (note-page.tsx), which is what phones show.
 * It stays open, as wide as it was, while a link in it goes to another note.
 */
export function NoteSheet({ view, focus, onOpenPage }: { view: OpenNoteView; focus: "title" | "content"; onOpenPage: () => void }) {
  const [expanded, setExpanded] = useState(false);
  const { editor } = view;

  return (
    <Sheet open onOpenChange={(open) => !open && view.close()}>
      <SheetContent hideClose className={cn("gap-3 p-4 sm:p-6", expanded ? "max-w-none" : "max-w-2xl")}>
        <SheetTitle className="sr-only">{view.title.trim() || "Note"}</SheetTitle>
        <SheetDescription className="sr-only">Changes save as you type.</SheetDescription>
        <div className="flex items-center gap-2">
          <NoteStatus badge status={editor.status} />
          <span className="ml-auto flex items-center gap-1">
            <button type="button" onClick={onOpenPage} aria-label="Open as page" title="Open as page" className={iconButtonClass}>
              <SquareArrowOutUpRight aria-hidden="true" className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => setExpanded((value) => !value)}
              aria-label={expanded ? "Exit full width" : "Full width"}
              title={expanded ? "Exit full width" : "Full width"}
              className={iconButtonClass}
            >
              {expanded ? <Minimize2 aria-hidden="true" className="h-4 w-4" /> : <Maximize2 aria-hidden="true" className="h-4 w-4" />}
            </button>
            <button
              type="button"
              onClick={view.askToDelete}
              aria-haspopup="dialog"
              aria-label="Delete note"
              title="Delete note"
              className="grid h-8 w-8 place-items-center rounded-lg text-muted hover:bg-danger-soft hover:text-danger"
            >
              <Trash2 aria-hidden="true" className="h-4 w-4" />
            </button>
            <button type="button" onClick={view.close} className={cn(uiPrimaryButtonClass, "ml-1 px-3 py-1.5")}>
              Done
            </button>
          </span>
        </div>
        <NoteNotices note={editor} />
        <NoteFields key={editor.id} view={view} focus={focus} />
      </SheetContent>
    </Sheet>
  );
}

/** The note itself, for as long as the sheet shows this one. */
function NoteFields({ view, focus }: { view: OpenNoteView; focus: "title" | "content" }) {
  const { editor, note } = view;
  const { fields } = editor;
  const titleInput = useRef<HTMLInputElement>(null);
  const textBox = useRef<HTMLTextAreaElement>(null);
  // SMART-05: the words marked in the text.
  const [selection, setSelection] = useState("");
  const dictation = useDictation([
    { box: textBox, change: (content) => editor.change({ content }) },
    { box: titleInput, change: (title) => editor.change({ title }) },
  ]);

  // After the sheet, which first takes the keyboard itself.
  useEffect(() => {
    const frame = window.requestAnimationFrame(() => {
      const field = focus === "title" ? titleInput.current : textBox.current;
      field?.focus();
      field?.setSelectionRange(field.value.length, field.value.length);
    });
    return () => window.cancelAnimationFrame(frame);
  }, [focus]);

  return (
    <>
      <label className="sr-only" htmlFor="note-title">
        Title
      </label>
      <input
        id="note-title"
        ref={titleInput}
        value={view.title}
        onChange={(event) => editor.change({ title: event.target.value })}
        onBlur={editor.flush}
        placeholder="Untitled note"
        className="w-full bg-transparent text-2xl font-bold tracking-tight text-ink outline-none placeholder:text-muted/70"
      />
      <NoteRecordings view={view} />
      <label className="sr-only" htmlFor="note-content">
        Note
      </label>
      <textarea
        id="note-content"
        ref={textBox}
        value={fields.content}
        onChange={(event) => editor.change({ content: event.target.value })}
        onSelect={(event) => setSelection(event.currentTarget.value.slice(event.currentTarget.selectionStart, event.currentTarget.selectionEnd))}
        onBlur={editor.flush}
        placeholder={view.isWriting ? undefined : "Start writing..."}
        className="min-h-64 w-full flex-1 resize-none bg-transparent text-base leading-7 text-ink outline-none placeholder:text-muted/70"
      />
      <DictationPanel dictation={dictation} />
      <DictationStatus dictation={dictation} />
      <div className="flex flex-wrap items-center gap-2 border-t border-line pt-3 text-xs text-muted">
        <label className="flex items-center gap-2">
          Project
          <select value={fields.projectId} onChange={(event) => editor.change({ projectId: event.target.value })} onBlur={editor.flush} className={controlClass}>
            <option value="">No project</option>
            {view.projects.map((project) => (
              <option key={project.id} value={project.id}>
                {project.name}
              </option>
            ))}
          </select>
        </label>
        <button
          type="button"
          // Keep the textarea's selection when the button is pressed.
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => textBox.current && void view.makeTask(textBox.current)}
          disabled={!taskFromSelection(selection).title}
          title={selection ? undefined : "Select text in the note first"}
          className={cn(uiButtonClass, "px-2.5 py-1 text-xs")}
        >
          <ListPlus aria-hidden="true" className="h-3.5 w-3.5" />
          Turn selection into task
        </button>
        <DictateButton words dictation={dictation} />
        <button type="button" onMouseDown={(event) => event.preventDefault()} onClick={(event) => view.recordVoiceNote(event.currentTarget)} className={cn(uiButtonClass, "px-2.5 py-1 text-xs")}>
          <AudioLines aria-hidden="true" className="h-3.5 w-3.5" />
          Voice note
        </button>
        {view.updatedAt ? <span className="ml-auto">Last updated {new Date(view.updatedAt).toLocaleString()}</span> : null}
      </div>
      {note ? (
        <div className="border-t border-line pt-3">
          <Attachments heading="h3" parent={{ kind: "note", id: note.id }} attachments={view.files} elsewhere={view.recordings.length} canAdd onChange={view.changeAttachments} />
        </div>
      ) : null}
      <NoteLinksPanel connections={view.connections} onOpenNote={view.openNote} onCreateNote={(title) => void view.makeNote(title)} />
    </>
  );
}
