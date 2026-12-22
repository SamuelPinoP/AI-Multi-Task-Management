"use client";

/** The project chat's files: a message's in the shared gallery, and the ones picked for the next message. */

import { AttachmentGallery, CLOSE_PATH, FileBadge, Icon, PlayGlyph, posterSrc } from "@/components/attachments/attachment-gallery";
import { attachmentKind, chatAttachmentUrls, formatFileSize } from "@/lib/attachments/display";
import { cn } from "@/lib/cn";

type ChatAttachment = {
  id: string;
  originalName: string;
  fileType: string;
  fileSize: number;
  /** Object URL of the local file while its message is still sending. */
  localUrl?: string;
  /** Upload progress from 0 to 1 while sending. */
  progress?: number;
};

/** The files of one chat message, from the chat's own storage, or from this browser while the message is sending. */
export function MessageAttachments({ attachments, projectId }: { attachments: ChatAttachment[]; projectId: string }) {
  const items = attachments.map(({ id, originalName: name, fileType: type, fileSize: size, localUrl, progress }) => {
    const urls = chatAttachmentUrls(projectId, id);
    const file = { id, name, type, size, kind: attachmentKind(type, name) };
    return localUrl
      ? { ...file, state: "busy" as const, progress, src: localUrl, openUrl: null, downloadUrl: null, previewUrl: null }
      : { ...file, state: "ready" as const, src: urls.view, openUrl: urls.view, downloadUrl: urls.download, previewUrl: urls.preview };
  });
  return (
    <div className="mt-3">
      <AttachmentGallery items={items} label="Attachments in this message" />
    </div>
  );
}

export type ComposerAttachment = { id: string; file: File; previewUrl: string };

/**
 * Previews of picked files are object URLs, which the browser generates as
 * `blob:<origin>/<uuid>`. Refuse anything else so a preview can never be a
 * script URL. encodeURI leaves such URLs unchanged; it marks the value as a
 * URL for code scanning, which otherwise traces the file name into `src`.
 */
function localPreviewUrl(url: string) {
  return url.startsWith("blob:") ? encodeURI(url) : undefined;
}

/** Thumbnails of the files picked for the next message. */
export function ComposerAttachmentTray({
  attachments,
  onRemove,
  className,
}: {
  attachments: ComposerAttachment[];
  onRemove: (id: string) => void;
  /** Padding around the thumbnails; keep at least pt-2 and pr-2 so the remove buttons aren't cut off. */
  className?: string;
}) {
  return (
    <ul aria-label="Files to send" className={cn("flex gap-3 overflow-x-auto px-3 pb-3 pt-2", className)}>
      {attachments.map(({ id, file, previewUrl }) => {
        const kind = attachmentKind(file.type, file.name);
        const preview = localPreviewUrl(previewUrl);
        return (
          <li key={id} className="relative w-24 shrink-0">
            <div className="relative h-20 w-24 overflow-hidden rounded-xl bg-zinc-100 ring-1 ring-zinc-200 dark:bg-zinc-800 dark:ring-zinc-700">
              {kind === "image" && preview ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={preview} alt="" className="h-full w-full object-cover" />
              ) : kind === "video" && preview ? (
                <>
                  <video src={posterSrc(preview)} preload="metadata" muted playsInline aria-hidden="true" className="h-full w-full bg-zinc-900 object-cover" />
                  <span className="absolute inset-0 flex items-center justify-center">
                    <span className="flex h-8 w-8 items-center justify-center rounded-full bg-white/90 text-zinc-950 shadow">
                      <PlayGlyph className="ml-0.5 h-4 w-4" />
                    </span>
                  </span>
                </>
              ) : (
                <span className="flex h-full w-full items-center justify-center">
                  <FileBadge kind={kind} fileName={file.name} />
                </span>
              )}
            </div>
            <p className="mt-1 truncate text-2xs font-medium text-zinc-800 dark:text-zinc-100" title={file.name}>
              {file.name}
            </p>
            <p className="font-mono text-2xs text-zinc-500">{formatFileSize(file.size)}</p>
            <button
              type="button"
              onClick={() => onRemove(id)}
              aria-label={`Remove ${file.name}`}
              className="absolute -right-2 -top-2 inline-flex h-6 w-6 items-center justify-center rounded-full bg-zinc-900 text-white shadow ring-2 ring-white transition hover:bg-zinc-700 dark:bg-zinc-100 dark:text-zinc-900 dark:ring-zinc-900 dark:hover:bg-zinc-300"
            >
              <Icon path={CLOSE_PATH} className="h-3 w-3" />
            </button>
          </li>
        );
      })}
    </ul>
  );
}
