"use client";

/**
 * The files attached to something, such as a note or a task, and every way to add more: picking them, or dropping or
 * pasting them anywhere on the page (#743). Anything else that takes attachments shows them with this too:
 * src/lib/attachments/items.ts says what another kind of item needs.
 */

import { Download, MonitorX, MoreHorizontal, Paperclip, Trash2 } from "lucide-react";
import { type RefObject, useId, useImperativeHandle, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AttachmentGallery, type GalleryItem } from "@/components/attachments/attachment-gallery";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { logInAgainAction, SESSION_ENDED_CHANGE } from "@/components/session-ended-text";
import { uiButtonClass } from "@/components/ui";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { HelpTip } from "@/components/ui/help-tip";
import { toast } from "@/components/ui/toaster";
import { attachFile, type AwayReason, deleteAttachment, getFile, removeFromDevice, RequestProblem, useFiles } from "@/lib/attachments/client";
import { attachmentPreviewUrl, attachmentRefusal, type AttachmentParent, type AttachmentView } from "@/lib/attachments/core";
import { attachmentKind, isMediaKind, opensInTab, shownType } from "@/lib/attachments/display";
import { useDroppedFiles, usePastedFiles } from "@/lib/attachments/incoming-files";
import { fileProblem, problemText } from "@/lib/attachments/problems";
import { cn } from "@/lib/cn";
import { ACCEPTED_FILE_TYPES } from "@/lib/project-chat-attachment-validation";
import { openGuestSignupFor } from "@/lib/workspace-events";

/** A file being attached. A photo or video shows from the file that was picked until it's kept here. */
type Adding = { id: string; file: File; src: string | null };

/** Opens the device's own picker, to choose files to attach. */
export type AttachmentPicker = { open: () => void };

/** What's said on a file that isn't on this device. Tapping it asks for it again, whatever it says. */
const AWAY_TEXT: Record<AwayReason | "removed", string> = {
  waiting: "Waiting for a device that has this file",
  gone: "This file is gone: no device has it any more",
  wifi: "Downloads on Wi-Fi. Tap to get it now",
  full: "No room in this browser. Tap to try again",
  unreached: "Couldn't reach AI Multi. Tap to try again",
  unsupported: "This browser can't keep files. Update it, or use another",
  removed: "Removed from this device. Tap to get it again",
};

export function Attachments({
  parent,
  attachments,
  canAdd,
  heading: Heading = "h2",
  onChange,
  before,
  picker: opener,
}: {
  parent: AttachmentParent;
  /** As the server has them. What's added or deleted here shows at once, before they come again. */
  attachments: readonly AttachmentView[];
  /** Whether this person may change what they're attached to: whoever may can also delete its files. */
  canAdd: boolean;
  heading?: "h2" | "h3";
  /** Tells a page that keeps the list itself what changed here. */
  onChange?: (change: (attachments: readonly AttachmentView[]) => AttachmentView[]) => void;
  /** Runs before files are attached, say to save the note they're for (#782). False attaches nothing. */
  before?: (files: readonly File[]) => Promise<boolean>;
  /**
   * For a page with a button of its own to add files, such as a note's tools (#782): this gets what opens the picker. Here
   * there's no Add files then, and nothing at all until there's a file.
   */
  picker?: RefObject<AttachmentPicker | null>;
}) {
  const headingId = useId();
  const place = useRef<HTMLElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const [adding, setAdding] = useState<Adding[]>([]);
  const [added, setAdded] = useState<AttachmentView[]>([]);
  const [deleted, setDeleted] = useState<string[]>([]);
  /** The attachment to confirm deleting, and whether that's because this device's copy is the last. */
  const [toDelete, setToDelete] = useState<{ attachment: AttachmentView; last: boolean } | null>(null);
  const [deleting, setDeleting] = useState(false);

  const shown = useMemo(() => {
    const known = new Set(attachments.map(({ id }) => id));
    return [...attachments, ...added.filter(({ id }) => !known.has(id))].filter(({ id }) => !deleted.includes(id));
  }, [added, attachments, deleted]);
  const files = useFiles(shown);
  useImperativeHandle(opener, () => ({ open: () => picker.current?.click() }), []);
  // What was added here is on this device, until someone deletes it for everyone: then it goes from the page too, which
  // may never have heard of it from the server.
  const still = added.filter(({ id }) => !files.held || files.held.has(id) || files.removed.has(id));
  if (still.length < added.length) setAdded(still);

  function sayWhyNot(error: unknown, name: string) {
    if (error instanceof RequestProblem) {
      if (error.status === 401) toast.error(SESSION_ENDED_CHANGE, { action: logInAgainAction });
      else if (!openGuestSignupFor(error.answer)) toast.error(error.message);
      return;
    }
    const { reason } = fileProblem(error);
    if (reason === "unknown") console.error("An attached file's change failed:", error);
    toast.error(problemText(reason, name));
  }

  async function add(picked: readonly File[]) {
    const refusals: string[] = [];
    const next: Adding[] = [];
    for (const file of picked) {
      const refusal = attachmentRefusal(file, shown.length + adding.length + next.length);
      if (refusal) refusals.push(refusal);
      else next.push({ id: crypto.randomUUID(), file, src: isMediaKind(attachmentKind(file.type, file.name)) ? URL.createObjectURL(file) : null });
    }
    if (refusals.length > 0) toast.error(refusals.length === 1 ? refusals[0] : `${refusals[0]} ${refusals.length - 1} more couldn't be attached either.`);
    if (next.length > 0 && before && !(await before(next.map(({ file }) => file)))) {
      for (const { src } of next) if (src) URL.revokeObjectURL(src);
      return;
    }
    setAdding((current) => [...current, ...next]);
    for (const { id, file, src } of next) {
      try {
        const { attachment } = await attachFile(id, parent, file);
        setAdded((current) => [...current, attachment]);
        onChange?.((current) => [...current.filter((other) => other.id !== id), attachment]);
      } catch (error) {
        sayWhyNot(error, file.name);
      }
      setAdding((current) => current.filter((other) => other.id !== id));
      if (src) URL.revokeObjectURL(src);
    }
  }

  usePastedFiles(place, (pasted) => void add(pasted), canAdd);
  const dragging = useDroppedFiles(place, (dropped) => void add(dropped), canAdd);

  async function getHere(id: string) {
    try {
      return await getFile(id);
    } catch (error) {
      sayWhyNot(error, shown.find((attachment) => attachment.id === id)?.name ?? "");
      return false;
    }
  }

  async function removeHere(attachment: AttachmentView) {
    try {
      if (await removeFromDevice(attachment.id)) toast.success(`Removed “${attachment.name}” from this device.`);
      else setToDelete({ attachment, last: true });
    } catch (error) {
      sayWhyNot(error, attachment.name);
    }
  }

  async function deleteEverywhere(attachment: AttachmentView) {
    setDeleting(true);
    try {
      await deleteAttachment(attachment.id);
      setDeleted((current) => [...current, attachment.id]);
      onChange?.((current) => current.filter(({ id }) => id !== attachment.id));
      setToDelete(null);
    } catch (error) {
      sayWhyNot(error, attachment.name);
    } finally {
      setDeleting(false);
    }
  }

  function menuFor(attachment: AttachmentView, here: boolean, url: string | null) {
    const { name } = attachment;
    if (!here && !canAdd) return undefined;
    return (
      <DropdownMenu>
        <DropdownMenuTrigger
          aria-label={`More actions for ${name}`}
          title="More actions"
          className="grid h-9 w-9 place-items-center rounded-[inherit] outline-none focus-visible:ring-2 focus-visible:ring-accent"
        >
          <MoreHorizontal aria-hidden="true" className="h-4 w-4" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="max-w-72">
          {files.noRoom.has(attachment.id) ? <DropdownMenuLabel>Stays on this device until there&rsquo;s room in the cloud for it</DropdownMenuLabel> : null}
          {url ? (
            <DropdownMenuItem asChild>
              <a href={url} download={name}>
                <Download aria-hidden="true" />
                Download
              </a>
            </DropdownMenuItem>
          ) : null}
          {here ? (
            <DropdownMenuItem onSelect={() => void removeHere(attachment)}>
              <MonitorX aria-hidden="true" />
              Remove from this device
            </DropdownMenuItem>
          ) : null}
          {canAdd ? (
            <DropdownMenuItem onSelect={() => setToDelete({ attachment, last: false })} className="text-danger [&_svg]:text-danger">
              <Trash2 aria-hidden="true" />
              Delete
            </DropdownMenuItem>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>
    );
  }

  function itemOf(attachment: AttachmentView): GalleryItem {
    const { id, name, type, size } = attachment;
    const file = { id, name, type, size, kind: attachmentKind(type, name), previewUrl: null, poster: attachment.previewType ? attachmentPreviewUrl(id) : null };
    const nowhere = { src: null, openUrl: null, downloadUrl: null };
    // This browser's storage hasn't said yet what's here, and most often everything is: only the place is kept.
    if (files.held === null) return { ...file, ...nowhere, state: "ready" };
    if (files.held.has(id)) {
      const url = files.urls.get(id) ?? null;
      return {
        ...file,
        state: "ready",
        progress: files.going.get(id),
        src: url,
        openUrl: opensInTab(shownType(type, name)) ? url : null,
        downloadUrl: url,
        menu: menuFor(attachment, true, url),
      };
    }
    const reason = files.removed.has(id) ? "removed" : files.away.get(id);
    const menu = menuFor(attachment, false, null);
    // Until AI Multi has answered, it's most likely on its way.
    if (files.coming.has(id) || !reason) return { ...file, ...nowhere, state: "busy", progress: files.coming.get(id), menu };
    return { ...file, ...nowhere, state: "away", detail: AWAY_TEXT[reason], menu };
  }

  const items: GalleryItem[] = [
    ...shown.map(itemOf),
    ...adding.map(({ id, file, src }): GalleryItem => {
      const { name, type, size } = file;
      return { id, name, type, size, kind: attachmentKind(type, name), state: "busy", detail: "Adding…", src, openUrl: null, downloadUrl: null, previewUrl: null };
    }),
  ];
  if (items.length === 0 && !canAdd) return null;

  const empty = Boolean(opener) && items.length === 0;

  return (
    <section ref={place} aria-labelledby={empty ? undefined : headingId} className={cn("grid grid-cols-1 gap-2", empty && "contents")}>
      <div className={cn("flex min-h-8 items-center gap-1", empty && "hidden")}>
        <Heading id={headingId} className="text-sm font-semibold text-ink">
          Attachments
        </Heading>
        <HelpTip label="About attachments">
          <p>
            Files go to every device of everyone who can see this, and stay there. The cloud only passes them on: a file is deleted from it once every device has
            it, or after 7 days.
          </p>
          <p>Logging out, or clearing this site&rsquo;s data, deletes this browser&rsquo;s copies.</p>
        </HelpTip>
        {canAdd ? (
          <>
            {opener ? null : (
              <button type="button" onClick={() => picker.current?.click()} className={cn(uiButtonClass, "ml-auto px-3 py-1.5 text-xs")}>
                <Paperclip aria-hidden="true" className="h-3.5 w-3.5" />
                Add files
              </button>
            )}
            <input
              ref={picker}
              type="file"
              multiple
              hidden
              accept={ACCEPTED_FILE_TYPES}
              aria-label="Files to attach"
              onChange={(event) => {
                const picked = [...(event.target.files ?? [])];
                // Cleared, so the same file can be picked again.
                event.target.value = "";
                void add(picked);
              }}
            />
          </>
        ) : null}
      </div>
      {items.length > 0 ? <AttachmentGallery items={items} label="Attachments" compact onGet={getHere} /> : null}

      {dragging
        ? createPortal(
            <div className="pointer-events-none fixed inset-0 z-[60] grid place-items-center bg-canvas/70 p-4">
              <p className="flex items-center gap-2 rounded-2xl border-2 border-dashed border-accent bg-raised px-6 py-5 text-base font-semibold text-ink shadow-raised">
                <Paperclip aria-hidden="true" className="h-5 w-5 text-accent" />
                Drop to attach
              </p>
            </div>,
            document.body,
          )
        : null}

      <ConfirmDialog
        open={Boolean(toDelete)}
        title={toDelete?.last ? "Delete the last copy?" : "Delete this attachment?"}
        message={
          toDelete?.last
            ? `No other device has “${toDelete.attachment.name}” yet, so removing it from this one deletes it for good, for everyone.`
            : `“${toDelete?.attachment.name}” is deleted from every device, for everyone who can see it.`
        }
        loading={deleting}
        onCancel={() => setToDelete(null)}
        onConfirm={() => {
          if (toDelete) void deleteEverywhere(toDelete.attachment);
        }}
      />
    </section>
  );
}
