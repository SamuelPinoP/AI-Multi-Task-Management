"use client";

/**
 * The files attached to something, such as a note or a task, and every way to add more: picking them, or dropping or
 * pasting them anywhere on the page (#743). Anything else that takes attachments shows them with this too: what to pass
 * is its `parent`, and what the server knows about its files (`attachmentsFor` in src/lib/attachments/server.ts).
 */

import { Download, MonitorX, MoreHorizontal, Paperclip, Trash2 } from "lucide-react";
import { useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AttachmentGallery, type GalleryItem } from "@/components/attachments/attachment-gallery";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { logInAgainAction, SESSION_ENDED_CHANGE } from "@/components/session-ended-text";
import { uiButtonClass } from "@/components/ui";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { HelpTip } from "@/components/ui/help-tip";
import { toast } from "@/components/ui/toaster";
import {
  attachFile,
  deleteAttachment,
  filesOnlyHere,
  getFile,
  removeFromDevice,
  RequestProblem,
  stopGettingFile,
  useFileActivity,
  useFileUrls,
} from "@/lib/attachments/client";
import { attachmentRefusal, type AttachmentParent, type AttachmentView } from "@/lib/attachments/core";
import { useDeviceIndex } from "@/lib/attachments/device-index";
import { attachmentKind, isMediaKind, opensInTab, shownType } from "@/lib/attachments/display";
import { useDroppedFiles, usePastedFiles } from "@/lib/attachments/incoming-files";
import { fileProblem, otherDevices, problemText } from "@/lib/attachments/problems";
import { cn } from "@/lib/cn";
import { useHydrated } from "@/lib/use-hydrated";

/** A file being attached. A photo or video shows from the file that was picked until it's kept here. */
type Adding = { id: string; file: File; src: string | null };

export function Attachments({
  parent,
  attachments,
  userId,
  canAdd,
  heading: Heading = "h2",
  onChange,
}: {
  parent: AttachmentParent;
  /** As the server has them. What's added or deleted here shows at once, before they come again. */
  attachments: readonly AttachmentView[];
  /** Whose page this is: only the person who attached a file can open it, on their own devices. */
  userId: string | null;
  canAdd: boolean;
  heading?: "h2" | "h3";
  /** Tells a page that keeps the list itself what changed here. */
  onChange?: (change: (attachments: readonly AttachmentView[]) => AttachmentView[]) => void;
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
  // Which files are on this device is known only in the browser.
  const hydrated = useHydrated();
  const device = useDeviceIndex();
  const activity = useFileActivity();

  const known = new Set(attachments.map(({ id }) => id));
  const shown = [...attachments, ...added.filter(({ id }) => !known.has(id))].filter(({ id }) => !deleted.includes(id));
  const urls = useFileUrls(shown);

  function sayWhyNot(error: unknown, attachment: Pick<AttachmentView, "name" | "copies">) {
    if (error instanceof RequestProblem && error.status === 401) {
      toast.error(SESSION_ENDED_CHANGE, { action: logInAgainAction });
      return;
    }
    const why = error instanceof RequestProblem ? error.message : problemText(fileProblem(error).reason, attachment, device.deviceId);
    if (why) toast.error(why);
  }

  async function add(files: readonly File[]) {
    const refusals: string[] = [];
    const next: Adding[] = [];
    for (const file of files) {
      const refusal = attachmentRefusal(file, shown.length + adding.length + next.length);
      if (refusal) refusals.push(refusal);
      else next.push({ id: crypto.randomUUID(), file, src: isMediaKind(attachmentKind(file.type, file.name)) ? URL.createObjectURL(file) : null });
    }
    if (refusals.length > 0) toast.error(refusals.length === 1 ? refusals[0] : `${refusals[0]} ${refusals.length - 1} more couldn't be attached either.`);
    setAdding((current) => [...current, ...next]);
    for (const { id, file, src } of next) {
      try {
        const attachment = await attachFile(id, parent, file);
        setAdded((current) => [...current, attachment]);
        onChange?.((current) => [...current.filter((other) => other.id !== id), attachment]);
      } catch (error) {
        sayWhyNot(error, { name: file.name, copies: [] });
      }
      setAdding((current) => current.filter((other) => other.id !== id));
      if (src) URL.revokeObjectURL(src);
    }
  }

  usePastedFiles(place, (files) => void add(files), canAdd);
  const dragging = useDroppedFiles(place, (files) => void add(files), canAdd);

  async function removeHere(attachment: AttachmentView) {
    try {
      const last = (await filesOnlyHere()).some(({ id }) => id === attachment.id);
      if (last) setToDelete({ attachment, last });
      else {
        await removeFromDevice(attachment.id);
        toast.success(`Removed “${attachment.name}” from this device.`);
      }
    } catch (error) {
      sayWhyNot(error, attachment);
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
      sayWhyNot(error, attachment);
    } finally {
      setDeleting(false);
    }
  }

  function itemOf(attachment: AttachmentView): GalleryItem {
    const { id, name, type, size, user } = attachment;
    const file = { id, name, type, size, kind: attachmentKind(type, name), openUrl: null, downloadUrl: null, previewUrl: null };
    if (user.id !== userId) return { ...file, state: "locked", src: null, detail: `Only on ${user.name || "someone else"}'s devices` };
    const now = activity.get(id);
    if (now && !now.problem) return { ...file, state: "busy", src: null, progress: now.progress, detail: now.progress === null ? "Connecting…" : undefined };
    const here = device.ids.includes(id);
    const url = (here && urls.get(id)) || null;
    const others = otherDevices(attachment, device.deviceId);
    return {
      ...file,
      // Most often the page opens where the file is, so a photo's place is kept until that's known.
      state: here || !hydrated ? "ready" : "away",
      src: url,
      openUrl: opensInTab(shownType(type, name)) ? url : null,
      downloadUrl: url,
      menu: hydrated ? (
        <DropdownMenu>
          <DropdownMenuTrigger
            aria-label={`More actions for ${name}`}
            title="More actions"
            className="grid h-9 w-9 place-items-center rounded-[inherit] outline-none focus-visible:ring-2 focus-visible:ring-accent"
          >
            <MoreHorizontal aria-hidden="true" className="h-4 w-4" />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="max-w-72">
            <DropdownMenuLabel>
              {here ? (others ? `On this device and ${others}` : "Only on this device") : others ? `On ${others}` : "None of your devices has it"}
            </DropdownMenuLabel>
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
            <DropdownMenuItem onSelect={() => setToDelete({ attachment, last: false })} className="text-danger [&_svg]:text-danger">
              <Trash2 aria-hidden="true" />
              Delete
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      ) : undefined,
    };
  }

  const items: GalleryItem[] = [
    ...shown.map(itemOf),
    ...adding.map(({ id, file, src }): GalleryItem => {
      const { name, type, size } = file;
      return { id, name, type, size, kind: attachmentKind(type, name), state: "busy", detail: "Adding…", src, openUrl: null, downloadUrl: null, previewUrl: null };
    }),
  ];
  if (items.length === 0 && !canAdd) return null;

  return (
    <section ref={place} aria-labelledby={headingId} className="grid grid-cols-1 gap-2">
      <div className="flex min-h-8 items-center gap-1">
        <Heading id={headingId} className="text-sm font-semibold text-ink">
          Attachments
        </Heading>
        <HelpTip label="About attachments">
          <p>
            Files stay on your own devices, not in the cloud. When you open one on another device, it comes straight from a device that has it, so keep AI
            Multi open there.
          </p>
          <p>Teammates see a file&rsquo;s name but can&rsquo;t open it. To share a file with them, send it in the project&rsquo;s chat.</p>
          <p>Clearing this site&rsquo;s data in a browser deletes the files it has.</p>
        </HelpTip>
        {canAdd ? (
          <>
            <button type="button" onClick={() => picker.current?.click()} className={cn(uiButtonClass, "ml-auto px-3 py-1.5 text-xs")}>
              <Paperclip aria-hidden="true" className="h-3.5 w-3.5" />
              Add files
            </button>
            <input
              ref={picker}
              type="file"
              multiple
              hidden
              aria-label="Files to attach"
              onChange={(event) => {
                const files = [...(event.target.files ?? [])];
                // Cleared, so the same file can be picked again.
                event.target.value = "";
                void add(files);
              }}
            />
          </>
        ) : null}
      </div>
      {items.length > 0 ? <AttachmentGallery items={items} label="Attachments" compact onGet={(id) => getById(shown, id)} onStop={stopGettingFile} /> : null}
      {shown.map((attachment) => {
        const problem = activity.get(attachment.id)?.problem;
        const why = problem ? problemText(problem, attachment, device.deviceId) : null;
        return why ? (
          <p key={attachment.id} role="alert" className="text-sm text-danger wrap-anywhere">
            {why}
          </p>
        ) : null;
      })}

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
            ? `No other device you've used this month has “${toDelete.attachment.name}”, so removing it from this one deletes it for good.`
            : `“${toDelete?.attachment.name}” is deleted from all your devices, for good.`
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

function getById(attachments: readonly AttachmentView[], id: string) {
  const attachment = attachments.find((other) => other.id === id);
  return attachment ? getFile(attachment) : Promise.resolve(false);
}
