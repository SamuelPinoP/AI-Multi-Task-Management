"use client";

/**
 * A note as a page (#782, epic SamuelPinoP/Multi#893). On a phone and a tablet it covers the whole screen: back, whether
 * it's saved, share and ⋯; the title; the project and the event; the text; what the note is connected to; and the tools,
 * at the bottom of the screen or right on the keyboard. The Android app has the same page (SamuelPinoP/Multi#906).
 *
 * On a computer it's a page of its own, at /notes/<id>, with the tools in the bar above it. The list opens notes in a side
 * sheet there (note-sheet.tsx).
 */

import { ArrowLeft, ArrowUpRight, AudioLines, CalendarDays, ChevronDown, createLucideIcon, Ellipsis, Folder, Link2, Paperclip, Share2, SquareCheckBig, Trash2, type LucideIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState, type ComponentProps, type ReactNode, type RefObject } from "react";
import { Attachments, type AttachmentPicker } from "@/components/attachments/attachments";
import { DictateButton, DictationPanel, DictationStatus, useDictation, type BoxDictation } from "@/components/dictation";
import { OfflineBanner } from "@/components/pwa";
import { SessionChangedBanner } from "@/components/session-watch";
import { PropertyPicker } from "@/components/tasks/property-picker";
import { barButtonClass } from "@/components/top-bar";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { GrowingTextarea } from "@/components/ui/growing-textarea";
import { keepToastsAbove, remeasureToasts } from "@/components/ui/toaster";
import { useTodayKey, useUserTimeZone } from "@/components/user-time-zone";
import { NoteRecordings } from "@/components/voice-notes/note-recordings";
import { cn } from "@/lib/cn";
import { formatEventDateTime } from "@/lib/event-time";
import { fillVisibleArea } from "@/lib/keyboard-inset";
import { editedWords, eventDayWords, wordsIn } from "@/lib/note-page";
import { isBlank } from "@/lib/note-saver";
import { projectColor } from "@/lib/project-color";
import { showCaret } from "@/lib/text-box";
import { NoteCards } from "./note-cards";
import { NoteLinkTool } from "./note-link-tool";
import { NoteNotices, NoteStatus } from "./note-status";
import type { OpenNoteView } from "./open-note";

/** The chain of the design, which the Android app draws too. The icon set has redrawn its own since. */
const Chain = createLucideIcon({
  name: "chain",
  node: [
    ["path", { d: "M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71", key: "right" }],
    ["path", { d: "M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71", key: "left" }],
  ],
});

/** A drawn 30 px, and 44 to a finger. */
const chipClass =
  "relative inline-flex h-7.5 max-w-full min-w-0 items-center gap-1.5 rounded-[0.625rem] border border-line bg-surface px-2.5 text-[0.8125rem] font-[550] text-muted outline-none transition-colors after:absolute after:-inset-x-0.5 after:-inset-y-[0.4375rem] hover:bg-surface-hover focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-60";

/** The text is 16.5 px, and never under the 16 px that keep an iPhone from zooming in (#337). */
const textClass = "text-[max(1.03125rem,16px)] leading-6.5";
const titleClass = "text-[1.5625rem] font-[650] leading-8 tracking-[-0.02em]";
const fieldClass = "bg-transparent text-ink outline-none placeholder:text-muted";

/** From so many characters on, the browser alone keeps the line being typed in sight: measuring it takes too long for every key. */
const LONG_TEXT = 20_000;

function ProjectChip({ view, disabled }: { view: OpenNoteView; disabled: boolean }) {
  const { editor, project, projects } = view;
  return (
    <PropertyPicker
      label="Change project"
      value={editor.fields.projectId}
      options={[
        { value: "", label: "No project", icon: <Folder aria-hidden="true" /> },
        ...projects.map((option) => ({
          value: option.id,
          label: option.name,
          icon: <span aria-hidden="true" className="h-2.25 w-2.25 shrink-0 rounded-full" style={{ backgroundColor: projectColor(option) }} />,
        })),
      ]}
      onSelect={(projectId) => {
        editor.change({ projectId });
        editor.flush();
      }}
    >
      <button type="button" disabled={disabled} aria-label={project ? `Project: ${project.name}` : undefined} className={cn(chipClass, project && "text-ink")}>
        {project ? (
          <>
            <span aria-hidden="true" className="h-2.25 w-2.25 shrink-0 rounded-full" style={{ backgroundColor: projectColor(project) }} />
            <span className="truncate">{project.name}</span>
            <ChevronDown aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
          </>
        ) : (
          <>
            <Folder aria-hidden="true" className="h-3.75 w-3.75 shrink-0" />
            Project
          </>
        )}
      </button>
    </PropertyPicker>
  );
}

/** What the list of events answers with for its first line. No event has it as an ID. */
const OPEN_EVENT = "open";

/** The event the note is for. Without one it shows while there are events to choose from: the project's, or one's own. */
function EventChip({ view }: { view: OpenNoteView }) {
  const { links, busy, setEvent } = view.connections;
  const today = useTodayKey();
  const router = useRouter();
  if (!links || (!links.event && !links.events.length)) return null;
  const { event, events } = links;
  const words = event ? `${event.title}, ${eventDayWords(event.startTime, today)}` : "Event";
  return (
    <PropertyPicker
      label="Change event"
      value={event?.id ?? ""}
      options={[
        ...(event ? [{ value: OPEN_EVENT, label: "Open event", icon: <ArrowUpRight aria-hidden="true" /> }] : []),
        { value: "", label: "No event", icon: <CalendarDays aria-hidden="true" /> },
        ...events.map((option) => ({ value: option.id, label: `${option.title} · ${formatEventDateTime(option.startTime)}`, icon: <CalendarDays aria-hidden="true" /> })),
      ]}
      onSelect={(id) => {
        if (event && id === OPEN_EVENT) router.push(`/events?event=${event.id}`);
        else void setEvent(id || null);
      }}
    >
      <button type="button" disabled={busy} aria-label={event ? `Event: ${words}` : undefined} className={chipClass}>
        <CalendarDays aria-hidden="true" className="h-3.75 w-3.75 shrink-0" />
        <span className="truncate">{words}</span>
      </button>
    </PropertyPicker>
  );
}

const toolClass = "h-11.5 w-11.5 min-w-11 hover:bg-surface-hover";

function ToolButton({ icon: Icon, label, className, ...props }: ComponentProps<"button"> & { icon: LucideIcon; label: string }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      // The text keeps the keyboard, and the words marked in it.
      onMouseDown={(event) => event.preventDefault()}
      className={cn(
        "grid shrink-0 place-items-center rounded-xl text-muted outline-none transition-colors hover:text-ink focus-visible:ring-2 focus-visible:ring-accent data-[state=open]:bg-surface-hover",
        toolClass,
        className,
      )}
      {...props}
    >
      <Icon aria-hidden="true" className="h-5 w-5" />
    </button>
  );
}

type ToolsProps = { view: OpenNoteView; box: RefObject<HTMLTextAreaElement | null>; picker: RefObject<AttachmentPicker | null>; dictation: BoxDictation };

/** The tools of a note. */
function NoteTools({ view, box, picker, dictation, className }: ToolsProps & { className?: string }) {
  return (
    <div role="group" aria-label="Tools" className={cn("items-center", className)}>
      <ToolButton icon={SquareCheckBig} label="Make a task" onClick={() => box.current && void view.makeTask(box.current)} />
      <ToolButton icon={Paperclip} label="Attach files" onClick={() => view.canAttach() && picker.current?.open()} />
      <NoteLinkTool notes={view.others} box={box}>
        <ToolButton icon={Chain} label="Link a note" />
      </NoteLinkTool>
      <DictateButton dictation={dictation} className={toolClass} />
      {/* Drawn 38 px tall, and 44 to a finger. */}
      <button
        type="button"
        onMouseDown={(event) => event.preventDefault()}
        onClick={(event) => view.recordVoiceNote(event.currentTarget)}
        className="relative ml-auto mr-1.5 flex h-9.5 min-w-0 items-center gap-1.75 rounded-full bg-accent-soft pl-2.75 pr-3.5 text-sm font-semibold text-accent outline-none transition-colors after:absolute after:-inset-y-0.75 after:inset-x-0 hover:bg-[color-mix(in_srgb,var(--accent)_10%,var(--accent-soft))] focus-visible:ring-2 focus-visible:ring-accent"
      >
        <AudioLines aria-hidden="true" className="h-4.5 w-4.5 shrink-0" />
        <span className="truncate">Voice note</span>
      </button>
    </div>
  );
}

/** The first line of ⋯. It's only there while the menu is open, so the words aren't counted at every key. */
function AboutNote({ view }: { view: OpenNoteView }) {
  const timeZone = useUserTimeZone();
  const words = wordsIn(view.editor.fields.content);
  return <DropdownMenuLabel>{view.updatedAt ? `Edited ${editedWords(view.updatedAt, new Date(), timeZone)} · ${words}` : words}</DropdownMenuLabel>;
}

function NoteMenu({ view }: { view: OpenNoteView }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button type="button" aria-label="More" title="More" className={cn(barButtonClass, "data-[state=open]:bg-surface-hover")}>
          <Ellipsis aria-hidden="true" className="h-5.25 w-5.25" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <AboutNote view={view} />
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => void view.copyLink()}>
          <Link2 aria-hidden="true" />
          Copy link
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={view.askToDelete} className="text-danger [&_svg]:text-danger">
          <Trash2 aria-hidden="true" />
          Delete note
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Where a note's page is: over the list and the app's bars on a phone and a tablet. On a computer it's in the page, or with `overList` not at all. */
export function NotePageFrame({ overList, onBack, bar, children }: { overList: boolean; onBack: () => void; bar?: ReactNode; children: ReactNode }) {
  const goBack = useEffectEvent(onBack);
  useEffect(() => {
    if (!overList) return;
    // Escape closes the note, as it does the side sheet, once a menu, a picker or a pop-up on top of it has had its turn.
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (event.target instanceof Element && event.target.closest('[role="dialog"], [role="menu"]')) return;
      goBack();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [overList]);

  return (
    <div
      ref={fillVisibleArea}
      data-note-page=""
      className={cn(
        "flex flex-col bg-canvas text-ink max-lg:visible max-lg:fixed max-lg:inset-x-0 max-lg:top-(--visible-top,0px) max-lg:z-40 max-lg:h-(--visible-height,100dvh)",
        overList && "lg:hidden",
      )}
    >
      {/* The app's own are under this page. */}
      <div className="shrink-0 lg:hidden">
        <OfflineBanner />
        <SessionChangedBanner />
      </div>
      <article className="flex min-h-0 flex-1 flex-col">
        <header className="z-10 flex h-14 shrink-0 items-center gap-0.5 px-1 lg:sticky lg:top-0 lg:border-b lg:border-line lg:bg-canvas lg:px-4">
          <button type="button" onClick={onBack} aria-label="Back" title="Back" className={barButtonClass}>
            <ArrowLeft aria-hidden="true" className="h-5.5 w-5.5" />
          </button>
          <span aria-hidden="true" className="flex-1" />
          {bar}
        </header>
        {children}
      </article>
    </div>
  );
}

export function NotePage({ view, overList, ready, focus }: {
  view: OpenNoteView;
  /** It covers the list, rather than being at its own address. */
  overList: boolean;
  /** False while React takes over the page the server sent (`useHydrated`). */
  ready: boolean;
  /** The field that the note's address asks to write in. */
  focus: "title" | "content" | null;
}) {
  const { editor } = view;
  const { fields } = editor;
  const heading = useRef<HTMLHeadingElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const titleBox = useRef<HTMLTextAreaElement>(null);
  const textBox = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<AttachmentPicker>(null);
  /** Opened from the list, rather than with the page. */
  const [openedHere] = useState(ready);

  /** Puts the caret after the last word. */
  function writeIn(box: HTMLTextAreaElement | null) {
    box?.focus({ preventScroll: true });
    box?.setSelectionRange(box.value.length, box.value.length);
  }

  // A new note is ready to write in, and one that opens to be read leaves the keyboard down. An iPhone's comes up only if
  // the field gets the focus during the tap, so this can't wait for the next frame.
  const start = useEffectEvent(() => {
    const field = focus ?? (isBlank(fields) && !view.recordings.length ? "content" : null);
    if (field) writeIn(field === "title" ? titleBox.current : textBox.current);
    else if (openedHere) heading.current?.focus({ preventScroll: true });
  });
  useLayoutEffect(() => {
    if (ready) start();
  }, [ready]);

  function keepLineInSight() {
    const box = document.activeElement;
    if (scroller.current && (box === textBox.current || box === titleBox.current)) showCaret(scroller.current, box as HTMLTextAreaElement);
  }
  // The keyboard comes up, or a tool or a notice makes the text's room shorter.
  const onResize = useEffectEvent(() => {
    keepLineInSight();
    remeasureToasts();
  });
  useEffect(() => {
    if (!scroller.current) return;
    const sizes = new ResizeObserver(() => onResize());
    sizes.observe(scroller.current);
    return () => sizes.disconnect();
  }, []);

  function type(part: { title: string } | { content: string }) {
    editor.change(part);
    if ("title" in part || part.content.length <= LONG_TEXT) window.requestAnimationFrame(keepLineInSight);
  }

  const dictation = useDictation(
    [
      { box: textBox, change: (content) => editor.change({ content }) },
      { box: titleBox, change: (title) => editor.change({ title }) },
    ],
    // The new words show, also while the text doesn't have the keyboard, as on a phone when someone reads the note.
    (box) => scroller.current && showCaret(scroller.current, box as HTMLTextAreaElement),
  );
  const tools = { view, box: textBox, picker, dictation };

  return (
    <NotePageFrame
      overList={overList}
      onBack={view.close}
      bar={
        <>
          <NoteStatus status={editor.status} className="mr-1" />
          <DictationStatus dictation={dictation} />
          <NoteTools {...tools} className="hidden lg:flex" />
          {/* Under the tools on a computer, over the page, so that the text stays where it is. */}
          <DictationPanel dictation={dictation} className="absolute right-4 top-full mt-2 w-100 max-w-[calc(100%-2rem)] shadow-raised max-lg:hidden" />
          <button type="button" onClick={() => void view.share()} aria-label="Share" title="Share" className={barButtonClass}>
            <Share2 aria-hidden="true" className="h-5 w-5" />
          </button>
          <NoteMenu view={view} />
        </>
      }
    >
      <h1 ref={heading} tabIndex={-1} className="sr-only">
        {view.title.trim() || "Note"}
      </h1>
      <NoteNotices note={editor} className="mx-auto w-full max-w-3xl shrink-0 px-5 pb-2 lg:px-8 lg:pt-4" />
      <div
        ref={scroller}
        // A tap below the words goes on writing after them.
        onClick={(event) => {
          if (event.target === event.currentTarget && ready) writeIn(textBox.current);
        }}
        className="relative min-h-0 flex-1 cursor-text overflow-y-auto overscroll-contain lg:overflow-visible"
      >
        <div className="mx-auto grid w-full max-w-3xl cursor-auto grid-cols-1 px-5 pb-8 pt-2 lg:px-8 lg:pt-8">
          <label htmlFor="note-title" className="sr-only">
            Title
          </label>
          <GrowingTextarea
            id="note-title"
            ref={titleBox}
            value={view.title}
            // A title is one line, however it wraps: pasted lines join, and Enter goes on to the text.
            onChange={(event) => type({ title: event.target.value.replace(/\s*[\r\n]+\s*/g, " ") })}
            onKeyDown={(event) => {
              if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
              event.preventDefault();
              textBox.current?.focus();
              textBox.current?.setSelectionRange(0, 0);
            }}
            onBlur={editor.flush}
            disabled={!ready}
            enterKeyHint="next"
            autoComplete="off"
            placeholder="Title"
            textClassName={titleClass}
            className={fieldClass}
          />
          <div className="mt-2.5 flex min-w-0 flex-wrap items-center gap-2">
            <ProjectChip view={view} disabled={!ready} />
            <EventChip view={view} />
          </div>
          <NoteRecordings view={view} className="mt-3.5" />
          <label htmlFor="note-content" className="sr-only">
            Note
          </label>
          <GrowingTextarea
            id="note-content"
            ref={textBox}
            value={fields.content}
            onChange={(event) => type({ content: event.target.value })}
            onBlur={editor.flush}
            disabled={!ready}
            placeholder={view.isWriting ? undefined : "Start writing"}
            wrapperClassName="mt-4"
            textClassName={textClass}
            className={fieldClass}
          />
          <div className="mt-4.5 grid grid-cols-1 gap-4.5">
            <Attachments
              parent={{ kind: "note", id: editor.id }}
              attachments={view.files}
              elsewhere={view.recordings.length}
              canAdd
              onChange={view.changeAttachments}
              before={view.readyForFiles}
              picker={picker}
            />
            <NoteCards connections={view.connections} onOpenNote={view.openNote} onMakeNote={(title) => void view.makeNote(title)} />
          </div>
        </div>
      </div>
      <NoteToolsBar {...tools} />
    </NotePageFrame>
  );
}

/** The tools at the bottom of the screen, above the phone's own gesture bar, or right on the keyboard while it's up. What's heard shows above them. */
function NoteToolsBar(tools: ToolsProps) {
  return (
    <div className="shrink-0 pb-[max(0px,calc(env(safe-area-inset-bottom)_-_var(--keyboard-inset,0px)))] lg:hidden">
      <div ref={keepToastsAbove}>
        <DictationPanel dictation={tools.dictation} className="mx-3 my-2" />
        <div className="h-13 border-t border-line bg-surface px-1.5">
          <NoteTools {...tools} className="flex h-full" />
        </div>
      </div>
    </div>
  );
}
