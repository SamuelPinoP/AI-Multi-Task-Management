"use client";

/**
 * Attached files as a gallery of tiles and cards, with a viewer over the page for each. The project chat shows a
 * message's files with it (project-chat-files.tsx), and notes and tasks theirs (attachments.tsx): where the files are
 * kept is up to them, so a new place to attach files only has to make `GalleryItem`s.
 */

import * as DialogPrimitive from "@radix-ui/react-dialog";
import {
  type ReactNode,
  type RefObject,
  type TouchEvent as ReactTouchEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import type { PDFDocumentProxy, RenderTask } from "pdfjs-dist";
import {
  type AttachmentKind,
  attachmentTypeLabel,
  canPreviewKind,
  extensionLabel,
  formatDuration,
  formatFileSize,
  isMediaKind,
  mediaGridLayout,
  type MediaTileLayout,
  parseCsv,
  textFormat,
} from "@/lib/attachments/display";
import { cn } from "@/lib/cn";
import { loadPdfDocument, pdfPageAspect, renderPdfPage } from "@/lib/pdf-client";

export type GalleryItem = {
  id: string;
  name: string;
  type: string;
  size: number;
  kind: AttachmentKind;
  /** "ready" opens in the viewer. "busy" can't be opened yet. "away" isn't here: opening it asks for it first, with the gallery's `onGet`. */
  state: "ready" | "busy" | "away";
  /** From 0 to 1: how much of it has arrived while it's busy, or has been sent on while it's ready. */
  progress?: number | null;
  /** Why it can't be opened yet, such as that it waits for a device that has it. */
  detail?: string;
  /** Where to show it from. Null while it isn't here, and for a moment while it's being opened. */
  src: string | null;
  /** A small picture that stands in for a photo or a video until it's here. It's asked for only then. */
  poster?: string | null;
  /** For "Open in a new tab". */
  openUrl: string | null;
  downloadUrl: string | null;
  /** A page that shows a Word document, where the server makes one. */
  previewUrl: string | null;
  /** The menu on its tile, in place of the card's Download button. */
  menu?: ReactNode;
};

const TEXT_PREVIEW_LIMIT = 512 * 1024;
/** A bigger PDF isn't loaded into memory: its card shows no first page, and the browser's own viewer opens it. */
const PDF_IN_MEMORY_BYTES = 64 * 1024 * 1024;

const COL_SPAN_CLASS: Record<MediaTileLayout["colSpan"], string> = {
  2: "col-span-2",
  3: "col-span-3",
  6: "col-span-6",
};

const ASPECT_CLASS: Record<MediaTileLayout["aspect"], string> = {
  wide: "aspect-video",
  landscape: "aspect-[4/3]",
  square: "aspect-square",
};

/** Media fragment that makes browsers paint a first frame as the poster. */
export function posterSrc(src: string) {
  return `${src}#t=0.1`;
}

function scrollParent(element: Element) {
  for (let node = element.parentElement; node; node = node.parentElement) {
    const { overflowY } = getComputedStyle(node);
    if (overflowY === "auto" || overflowY === "scroll") return node;
  }
  return null;
}

/** Sets `true` once the element has come near the visible area, then stays true. */
function useNearViewport<T extends Element>(ref: RefObject<T | null>) {
  const [near, setNear] = useState(false);

  useEffect(() => {
    const element = ref.current;
    if (!element || near) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setNear(true);
          observer.disconnect();
        }
      },
      // Observe within the nearest scroller, such as the chat's: the margin only applies to
      // the root, so with the page viewport as root nothing would load early.
      { root: scrollParent(element), rootMargin: "300px" },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [near, ref]);

  return near;
}

// ---------------------------------------------------------------------------
// Icons

export function Icon({ path, className = "h-4 w-4" }: { path: string; className?: string }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.8" className={className}>
      <path d={path} strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

const DOWNLOAD_PATH = "M10 3.5v9m0 0-3.5-3.5M10 12.5l3.5-3.5M4 15.5h12";
const EXTERNAL_PATH = "M11.5 3.5h5v5m0-5-7 7M8.5 4.5H5A1.5 1.5 0 0 0 3.5 6v9A1.5 1.5 0 0 0 5 16.5h9a1.5 1.5 0 0 0 1.5-1.5v-3.5";
export const CLOSE_PATH = "m5 5 10 10M15 5 5 15";
const PREV_PATH = "M12.5 4.5 7 10l5.5 5.5";
const NEXT_PATH = "M7.5 4.5 13 10l-5.5 5.5";

export function PlayGlyph({ className = "h-6 w-6" }: { className?: string }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" fill="currentColor" className={className}>
      <path d="M8 5.14v13.72a1 1 0 0 0 1.52.85l11.05-6.86a1 1 0 0 0 0-1.7L9.52 4.29A1 1 0 0 0 8 5.14Z" />
    </svg>
  );
}

function Spinner({ className = "h-6 w-6" }: { className?: string }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" className={`animate-spin ${className}`}>
      <circle cx="12" cy="12" r="9" stroke="currentColor" strokeOpacity="0.25" strokeWidth="3" />
      <path d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
    </svg>
  );
}

const BADGE_COLORS: Record<AttachmentKind, string> = {
  image: "bg-sky-100 text-sky-700 dark:bg-sky-950/60 dark:text-sky-300",
  video: "bg-violet-100 text-violet-700 dark:bg-violet-950/60 dark:text-violet-300",
  audio: "bg-pink-100 text-pink-700 dark:bg-pink-950/60 dark:text-pink-300",
  pdf: "bg-red-100 text-red-700 dark:bg-red-950/60 dark:text-red-300",
  docx: "bg-blue-100 text-blue-700 dark:bg-blue-950/60 dark:text-blue-300",
  word: "bg-blue-100 text-blue-700 dark:bg-blue-950/60 dark:text-blue-300",
  spreadsheet: "bg-emerald-100 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300",
  presentation: "bg-orange-100 text-orange-700 dark:bg-orange-950/60 dark:text-orange-300",
  text: "bg-zinc-200 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-200",
  archive: "bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300",
  file: "bg-zinc-200 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-200",
};

/** A small document-shaped badge carrying the file extension. */
export function FileBadge({ kind, fileName, size = "md" }: { kind: AttachmentKind; fileName: string; size?: "sm" | "md" | "lg" }) {
  const sizeClass =
    size === "lg" ? "h-24 w-20 rounded-2xl text-base" : size === "sm" ? "h-10 w-9 rounded-lg text-2xs" : "h-11 w-10 rounded-xl text-2xs";
  return (
    <span
      aria-hidden="true"
      className={`relative inline-flex shrink-0 items-end justify-center pb-1.5 font-bold tracking-wide ${sizeClass} ${BADGE_COLORS[kind]}`}
    >
      <span className="absolute right-0 top-0 h-1/4 w-1/4 rounded-bl-md bg-black/10 dark:bg-white/10" />
      {extensionLabel(fileName).slice(0, 4)}
    </span>
  );
}

// ---------------------------------------------------------------------------
// Gallery

/**
 * Attached files: photos and videos in a grid, documents as preview cards, and a viewer for each. `label` names the
 * lot for screen readers, such as "Attachments in this message".
 */
export function AttachmentGallery({
  items,
  label,
  compact = false,
  onGet,
}: {
  items: GalleryItem[];
  label: string;
  /** For a page the files are only part of: a photo on its own stays small there. */
  compact?: boolean;
  /** Gets a file that isn't here. Resolves with whether it is now. */
  onGet?: (id: string) => Promise<boolean>;
}) {
  const [openId, setOpenId] = useState<string | null>(null);
  const awaitOpening = useAwaitedOpening(setOpenId);
  const media = items.filter((item) => isMediaKind(item.kind) && (item.state === "ready" || item.src !== null || Boolean(item.poster)));
  const documents = items.filter((item) => !media.includes(item));
  // The viewer steps through the files that are here, in the order they're shown.
  const ready = [...media, ...documents].filter((item) => item.state === "ready");
  const openIndex = ready.findIndex((item) => item.id === openId);
  const layout = mediaGridLayout(media.length);

  function open(item: GalleryItem) {
    if (item.state === "ready") setOpenId(item.id);
    else if (item.state === "away" && onGet) awaitOpening(item.id, onGet(item.id));
  }

  return (
    <div className="flex flex-col gap-2">
      {media.length > 0 ? (
        <div
          className={cn(
            "grid w-full grid-cols-6 gap-1 overflow-hidden rounded-2xl ring-1 ring-zinc-200/80 dark:ring-zinc-800",
            media.length > 1 ? "max-w-2xl" : compact ? "max-w-sm" : "max-w-xl",
          )}
        >
          {media.map((item, index) => (
            <MediaTile key={item.id} item={item} layout={layout[index]} single={media.length === 1} onOpen={() => open(item)} />
          ))}
        </div>
      ) : null}
      {documents.length > 0 ? (
        <div className={cn("grid w-full max-w-2xl grid-cols-1 gap-2", documents.length > 1 ? "sm:grid-cols-2" : "sm:max-w-sm", compact && "items-start")}>
          {documents.map((item) => (
            <DocumentCard key={item.id} item={item} onOpen={() => open(item)} />
          ))}
        </div>
      ) : null}
      {openIndex >= 0 ? (
        <AttachmentViewer items={ready} index={openIndex} label={label} onShow={setOpenId} onClose={() => setOpenId(null)} />
      ) : null}
    </div>
  );
}

/**
 * Opens a file that's still on its way here once it's here, so opening one from another device takes one click. Someone
 * who has clicked or typed anything since is busy with something else by then, and the file only shows as here.
 */
function useAwaitedOpening(open: (id: string) => void) {
  const awaited = useRef<string | null>(null);

  useEffect(() => {
    const moveOn = () => {
      awaited.current = null;
    };
    // On the way down, so the click that asks for a file comes after.
    document.addEventListener("pointerdown", moveOn, true);
    document.addEventListener("keydown", moveOn, true);
    return () => {
      moveOn();
      document.removeEventListener("pointerdown", moveOn, true);
      document.removeEventListener("keydown", moveOn, true);
    };
  }, []);

  return (id: string, coming: Promise<boolean>) => {
    awaited.current = id;
    void coming.then((here) => {
      if (awaited.current !== id) return;
      awaited.current = null;
      if (here) open(id);
    });
  };
}

/** How far along a file is, as "42%", or null when it isn't on its way, or that isn't known. */
function percentOf(item: GalleryItem) {
  return typeof item.progress === "number" ? `${Math.round(item.progress * 100)}%` : null;
}

/** Laid over the picture of a file that's being added. */
function BusyOverlay({ item }: { item: GalleryItem }) {
  const percent = percentOf(item);
  return (
    <span className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-black/45 text-white">
      <Spinner className="h-7 w-7" />
      <span className="text-xs font-semibold tabular-nums">{percent ?? item.detail ?? "Uploading"}</span>
      {percent ? (
        <span className="absolute inset-x-0 bottom-0 h-1 bg-white/25">
          <span className="block h-full bg-white transition-[width]" style={{ width: percent }} />
        </span>
      ) : null}
    </span>
  );
}

/** A line along the bottom of a file that's arriving, or being sent on, without hiding what it shows meanwhile. */
function ProgressLine({ item }: { item: GalleryItem }) {
  const percent = percentOf(item);
  if (!percent) return null;
  return (
    <span
      role="progressbar"
      aria-label={`${item.state === "ready" ? "Sending" : "Getting"} ${item.name}`}
      aria-valuenow={Math.round((item.progress ?? 0) * 100)}
      className="pointer-events-none absolute inset-x-0 bottom-0 h-1 bg-black/25 dark:bg-white/20"
    >
      <span className="block h-full bg-accent transition-[width]" style={{ width: percent }} />
    </span>
  );
}

function MediaTile({
  item,
  layout,
  single,
  onOpen,
}: {
  item: GalleryItem;
  layout: MediaTileLayout;
  single: boolean;
  onOpen: () => void;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  const near = useNearViewport(ref);
  const [duration, setDuration] = useState("");
  const [loadedSrc, setLoadedSrc] = useState<string | null>(null);
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const [stoodIn, setStoodIn] = useState(false);
  const { name, kind, src, detail } = item;
  const loaded = src !== null && loadedSrc === src;
  const failed = src !== null && failedSrc === src;
  // Once shown, the small picture stays under the file until that has loaded, so the tile never goes blank. A photo this
  // browser can't draw, such as a HEIC one, keeps it.
  if ((item.state !== "ready" || failed) && !stoodIn) setStoodIn(true);
  const standIn = stoodIn && item.poster ? item.poster : null;
  const isVideo = kind === "video";
  const fit = single ? "object-contain" : "object-cover";
  const adding = item.state === "busy" && !item.poster;
  const backdrop = standIn ?? (isVideo || failed ? null : src);

  return (
    <div
      ref={ref}
      className={`group relative overflow-hidden bg-zinc-900 ${COL_SPAN_CLASS[layout.colSpan]} ${
        single && !isVideo ? "aspect-[16/10]" : ASPECT_CLASS[layout.aspect]
      }`}
    >
      {near && single && backdrop ? (
        // A blurred copy fills the frame so photos of any shape look intentional.
        // eslint-disable-next-line @next/next/no-img-element
        <img src={backdrop} alt="" aria-hidden="true" className="absolute inset-0 h-full w-full scale-110 object-cover opacity-60 blur-2xl" />
      ) : null}
      {near && standIn && !loaded ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={standIn} alt="" className={`absolute inset-0 h-full w-full ${fit}`} />
      ) : null}
      {near && src && !failed ? (
        isVideo ? (
          <video
            src={posterSrc(src)}
            preload="metadata"
            muted
            playsInline
            tabIndex={-1}
            aria-hidden="true"
            onLoadedMetadata={(event) => setDuration(formatDuration(event.currentTarget.duration))}
            onLoadedData={() => setLoadedSrc(src)}
            onError={() => setFailedSrc(src)}
            className={`pointer-events-none absolute inset-0 h-full w-full ${fit} transition duration-300 group-hover:scale-[1.03]`}
          />
        ) : (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={src}
            alt=""
            decoding="async"
            onLoad={() => setLoadedSrc(src)}
            onError={() => setFailedSrc(src)}
            className={`absolute inset-0 h-full w-full ${fit} transition duration-300 group-hover:scale-[1.03]`}
          />
        )
      ) : null}
      {failed && !standIn ? (
        <span className="absolute inset-0 flex items-center justify-center bg-zinc-800">
          <FileBadge kind={kind} fileName={name} />
        </span>
      ) : null}
      {isVideo ? (
        <>
          <span className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/60 via-black/0 to-black/10" />
          {item.state === "ready" || adding ? (
            <span className="pointer-events-none absolute inset-0 flex items-center justify-center">
              <span
                className={`flex items-center justify-center rounded-full bg-white/95 text-zinc-950 shadow-xl ring-1 ring-black/10 transition duration-200 group-hover:scale-110 ${
                  layout.colSpan === 2 ? "h-11 w-11" : "h-14 w-14"
                }`}
              >
                <PlayGlyph className={layout.colSpan === 2 ? "ml-0.5 h-5 w-5" : "ml-1 h-6 w-6"} />
              </span>
            </span>
          ) : (
            // It can't play before it's here. A mark in the corner says it's a video, clear of the words and the menu.
            <span className="pointer-events-none absolute left-2 top-2 rounded-md bg-black/65 p-1 text-white">
              <PlayGlyph className="h-4 w-4" />
            </span>
          )}
          {detail ? null : (
            <span className="pointer-events-none absolute inset-x-2 bottom-2 flex items-center justify-between gap-2 text-xs font-medium text-white">
              <span className="truncate drop-shadow">{name}</span>
              {duration ? <span className="shrink-0 rounded-md bg-black/65 px-1.5 py-0.5 tabular-nums">{duration}</span> : null}
            </span>
          )}
        </>
      ) : (
        <span className="pointer-events-none absolute inset-0 bg-black/0 transition group-hover:bg-black/10" />
      )}
      {adding ? <BusyOverlay item={item} /> : null}
      {detail && !adding ? <span className="pointer-events-none absolute inset-x-0 bottom-0 bg-black/70 px-3 py-2 text-xs font-medium text-white">{detail}</span> : null}
      {adding ? null : <ProgressLine item={item} />}
      {/* Laid over the tile, so the name, duration and progress shown on it
          aren't part of the button and can't contradict its label (WCAG 2.5.3). */}
      <button
        type="button"
        onClick={onOpen}
        disabled={item.state === "busy" || (item.state === "ready" && !src)}
        aria-label={`${item.state === "away" ? "Get" : isVideo ? "Play" : "Open"} ${name}`}
        title={name}
        className="absolute inset-0 outline-none focus-visible:ring-4 focus-visible:ring-inset focus-visible:ring-sky-400 disabled:cursor-progress"
      />
      {item.menu ? <div className="absolute right-2 top-2 rounded-full bg-black/60 text-white transition hover:bg-black/80">{item.menu}</div> : null}
    </div>
  );
}

function DocumentCard({ item, onOpen }: { item: GalleryItem; onOpen: () => void }) {
  const { name, kind, state, src, detail } = item;
  const busy = state === "busy";
  const [pages, setPages] = useState<number | null>(null);
  const thumbnail =
    kind === "pdf" && src && item.size <= PDF_IN_MEMORY_BYTES ? (
      <PdfThumbnail src={src} kind={kind} fileName={name} onPages={setPages} />
    ) : kind === "docx" && item.previewUrl && !busy ? (
      <DocxThumbnail src={item.previewUrl} title={name} />
    ) : null;
  const percent = percentOf(item);

  return (
    <div className="group relative overflow-hidden rounded-2xl bg-white shadow-sm ring-1 ring-zinc-200 transition hover:-translate-y-0.5 hover:shadow-md hover:ring-zinc-300 dark:bg-zinc-900 dark:ring-zinc-800 dark:hover:ring-zinc-700">
      {thumbnail ? (
        <div className="relative aspect-[16/9] overflow-hidden bg-zinc-100 dark:bg-zinc-800/70">
          {thumbnail}
          {busy ? <BusyOverlay item={item} /> : null}
        </div>
      ) : null}
      <div className="flex items-center gap-3 p-3 pr-14">
        <span className="relative">
          {state === "away" ? (
            <span aria-hidden="true" className="flex h-11 w-10 items-center justify-center rounded-xl bg-accent-soft text-accent">
              <Icon path={DOWNLOAD_PATH} className="h-5 w-5" />
            </span>
          ) : (
            <FileBadge kind={kind} fileName={name} />
          )}
          {busy && !thumbnail ? (
            <span className="absolute inset-0 flex items-center justify-center rounded-xl bg-white/70 text-zinc-700 dark:bg-zinc-900/70 dark:text-zinc-200">
              <Spinner className="h-5 w-5" />
            </span>
          ) : null}
        </span>
        <div className="min-w-0">
          {/* The file name is the button's whole text; its ::after covers the card, so the whole card opens the viewer. */}
          <button
            type="button"
            onClick={onOpen}
            disabled={busy || (state === "ready" && !src)}
            aria-label={`${state === "away" ? "Get" : "Open"} ${name}`}
            className="block w-full truncate text-left text-sm font-semibold text-zinc-900 outline-none after:absolute after:inset-0 after:rounded-2xl focus-visible:after:ring-4 focus-visible:after:ring-inset focus-visible:after:ring-sky-400 disabled:cursor-progress dark:text-zinc-100"
          >
            {name}
          </button>
          <p className={cn("text-xs text-zinc-500 dark:text-zinc-400", !detail && "truncate")}>
            {detail ?? attachmentTypeLabel(kind, name)} · {formatFileSize(item.size)}
            {pages ? ` · ${pages} page${pages === 1 ? "" : "s"}` : ""}
            {busy && percent ? ` · ${percent}` : ""}
          </p>
        </div>
      </div>
      {busy ? null : <ProgressLine item={item} />}
      {item.menu ? (
        <div className={cn(cardActionClass, "bottom-4")}>{item.menu}</div>
      ) : item.downloadUrl && !busy ? (
        <a href={item.downloadUrl} download={name} aria-label={`Download ${name}`} title="Download" className={cn(cardActionClass, "h-9 w-9")}>
          <Icon path={DOWNLOAD_PATH} />
        </a>
      ) : null}
    </div>
  );
}

const cardActionClass =
  "absolute bottom-3 right-3 inline-flex items-center justify-center rounded-xl text-zinc-500 transition hover:bg-zinc-100 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100";

/** First page of a PDF, drawn by pdf.js; falls back to a badge if it can't load. */
function PdfThumbnail({
  src,
  kind,
  fileName,
  onPages,
}: {
  src: string;
  kind: AttachmentKind;
  fileName: string;
  onPages: (pages: number) => void;
}) {
  const frameRef = useRef<HTMLSpanElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const near = useNearViewport(frameRef);
  const [state, setState] = useState<"loading" | "ready" | "failed">("loading");

  useEffect(() => {
    if (!near) return;
    let cancelled = false;
    let task: RenderTask | null = null;

    (async () => {
      try {
        const doc = await loadPdfDocument(src);
        if (cancelled) return;
        onPages(doc.numPages);
        const canvas = canvasRef.current;
        const width = canvas?.parentElement?.clientWidth;
        if (!canvas || !width) return;
        task = await renderPdfPage(doc, 1, canvas, width);
        if (cancelled) {
          task.cancel();
          return;
        }
        await task.promise;
        if (!cancelled) setState("ready");
      } catch {
        if (!cancelled) setState("failed");
      }
    })();

    return () => {
      cancelled = true;
      task?.cancel();
    };
  }, [near, onPages, src]);

  return (
    <span ref={frameRef} className="absolute inset-0 block">
      <span
        className={`absolute inset-x-5 top-4 bottom-0 overflow-hidden rounded-t-lg bg-white shadow-lg ring-1 ring-black/5 transition-opacity duration-300 ${
          state === "ready" ? "opacity-100" : "opacity-0"
        }`}
      >
        <canvas ref={canvasRef} className="block w-full" />
      </span>
      {state !== "ready" ? (
        <span className="absolute inset-0 flex items-center justify-center text-zinc-400">
          {state === "loading" ? <Spinner /> : <FileBadge kind={kind} fileName={fileName} size="lg" />}
        </span>
      ) : null}
    </span>
  );
}

/** First page of a Word document, from the server's HTML preview scaled down. */
function DocxThumbnail({ src, title }: { src: string; title: string }) {
  const frameRef = useRef<HTMLSpanElement | null>(null);
  const near = useNearViewport(frameRef);
  const [loaded, setLoaded] = useState(false);

  return (
    <span ref={frameRef} className="absolute inset-0 block">
      {near ? (
        <iframe
          src={src}
          title={`Preview of ${title}`}
          sandbox=""
          tabIndex={-1}
          aria-hidden="true"
          onLoad={() => setLoaded(true)}
          className={`pointer-events-none absolute left-0 top-0 origin-top-left border-0 transition-opacity duration-300 ${loaded ? "opacity-100" : "opacity-0"}`}
          style={{ width: "250%", height: "250%", transform: "scale(0.4)" }}
        />
      ) : null}
      {!loaded ? (
        <span className="absolute inset-0 flex items-center justify-center text-zinc-400">
          <Spinner />
        </span>
      ) : null}
    </span>
  );
}

// ---------------------------------------------------------------------------
// Viewer

const viewerButtonClass =
  "inline-flex h-10 items-center justify-center gap-2 rounded-xl px-3 text-sm font-medium text-white/85 transition hover:bg-white/10 hover:text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-white";

/**
 * Shows one file over the whole page, and steps through the rest. It's a Radix dialog, so it also works over another
 * one, such as the note its file is on.
 */
function AttachmentViewer({
  items,
  index,
  label,
  onShow,
  onClose,
}: {
  items: GalleryItem[];
  index: number;
  label: string;
  onShow: (id: string) => void;
  onClose: () => void;
}) {
  const closeRef = useRef<HTMLButtonElement | null>(null);
  const openedFrom = useRef<Element | null>(null);
  const touchStartX = useRef<number | null>(null);
  const item = items[index];
  const count = items.length;
  const { name, kind, openUrl, downloadUrl } = item;

  const step = useCallback(
    (delta: number) => {
      if (count > 1) onShow(items[(index + delta + count) % count].id);
    },
    [count, index, items, onShow],
  );

  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      const target = event.target as HTMLElement | null;
      // Arrow keys seek inside a focused video and move inside form fields.
      if (target?.closest("video, audio, input, textarea, select")) return;
      if (event.key === "ArrowLeft") step(-1);
      if (event.key === "ArrowRight") step(1);
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [step]);

  function handleTouchEnd(event: ReactTouchEvent) {
    const startX = touchStartX.current;
    touchStartX.current = null;
    if (startX === null) return;
    const deltaX = event.changedTouches[0].clientX - startX;
    if (Math.abs(deltaX) > 60) step(deltaX < 0 ? 1 : -1);
  }

  return (
    <DialogPrimitive.Root
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-[70] bg-zinc-950/95 backdrop-blur-sm" />
        <DialogPrimitive.Content
          aria-describedby={undefined}
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            openedFrom.current = document.activeElement;
            closeRef.current?.focus();
          }}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            if (openedFrom.current instanceof HTMLElement) openedFrom.current.focus();
          }}
          className="fixed inset-0 z-[70] flex flex-col text-white outline-none"
        >
          <DialogPrimitive.Title className="sr-only">{`${name}${count > 1 ? `, ${index + 1} of ${count}` : ""}`}</DialogPrimitive.Title>
          <header className="flex items-center gap-3 border-b border-white/10 px-3 py-2 sm:px-5">
            <FileBadge kind={kind} fileName={name} size="sm" />
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-semibold">{name}</p>
              <p className="truncate text-xs text-white/60">
                {attachmentTypeLabel(kind, name)} · {formatFileSize(item.size)}
                {count > 1 ? ` · ${index + 1} of ${count}` : ""}
              </p>
            </div>
            {openUrl ? (
              <a href={openUrl} target="_blank" rel="noopener noreferrer" className={viewerButtonClass} title="Open in a new tab" aria-label="Open in a new tab">
                <Icon path={EXTERNAL_PATH} />
                <span className="hidden sm:inline">Open</span>
              </a>
            ) : null}
            {downloadUrl ? (
              <a href={downloadUrl} download={name} className={viewerButtonClass} title="Download" aria-label={`Download ${name}`}>
                <Icon path={DOWNLOAD_PATH} />
                <span className="hidden sm:inline">Download</span>
              </a>
            ) : null}
            <button ref={closeRef} type="button" onClick={onClose} className={viewerButtonClass} aria-label="Close preview" title="Close (Esc)">
              <Icon path={CLOSE_PATH} className="h-5 w-5" />
            </button>
          </header>

          <div
            className="relative flex min-h-0 flex-1 items-center justify-center p-2 sm:px-20 sm:py-4"
            onTouchStart={(event) => {
              touchStartX.current = event.touches[0].clientX;
            }}
            onTouchEnd={handleTouchEnd}
            onClick={(event) => {
              if (event.target === event.currentTarget) onClose();
            }}
          >
            <ViewerStage key={item.id} item={item} />
            {count > 1 ? (
              <>
                <button
                  type="button"
                  onClick={() => step(-1)}
                  aria-label="Previous attachment"
                  className="absolute left-2 top-1/2 hidden h-12 w-12 -translate-y-1/2 items-center justify-center rounded-full bg-white/10 text-white shadow-lg ring-1 ring-white/15 backdrop-blur transition hover:bg-white/20 sm:flex"
                >
                  <Icon path={PREV_PATH} className="h-6 w-6" />
                </button>
                <button
                  type="button"
                  onClick={() => step(1)}
                  aria-label="Next attachment"
                  className="absolute right-2 top-1/2 hidden h-12 w-12 -translate-y-1/2 items-center justify-center rounded-full bg-white/10 text-white shadow-lg ring-1 ring-white/15 backdrop-blur transition hover:bg-white/20 sm:flex"
                >
                  <Icon path={NEXT_PATH} className="h-6 w-6" />
                </button>
              </>
            ) : null}
          </div>

          {count > 1 ? (
            <nav aria-label={label} className="flex justify-center gap-2 overflow-x-auto border-t border-white/10 px-3 py-3">
              {items.map((entry, entryIndex) => (
                <ViewerThumb key={entry.id} item={entry} active={entryIndex === index} onSelect={() => onShow(entry.id)} />
              ))}
            </nav>
          ) : null}
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

function ViewerThumb({ item, active, onSelect }: { item: GalleryItem; active: boolean; onSelect: () => void }) {
  const { name, kind, src } = item;
  // Only pictures dim on inactive thumbs: a dimmed file badge loses its contrast.
  const dim = active ? "" : "opacity-55 transition group-hover:opacity-90";
  return (
    <div
      className={`group relative h-14 w-14 shrink-0 overflow-hidden rounded-xl bg-zinc-800 ${
        active ? "ring-2 ring-white" : "ring-1 ring-white/15"
      }`}
    >
      {kind === "image" && src ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={src} alt="" className={`h-full w-full object-cover ${dim}`} />
      ) : kind === "video" && src ? (
        <>
          <video src={posterSrc(src)} preload="metadata" muted playsInline tabIndex={-1} aria-hidden="true" className={`pointer-events-none h-full w-full object-cover ${dim}`} />
          <span className="absolute inset-0 flex items-center justify-center bg-black/25">
            <PlayGlyph className="h-4 w-4" />
          </span>
        </>
      ) : (
        <span className="flex h-full w-full items-center justify-center">
          <FileBadge kind={kind} fileName={name} size="sm" />
        </span>
      )}
      {/* Laid over the thumb, so the badge's text isn't part of the button (WCAG 2.5.3). */}
      <button
        type="button"
        onClick={onSelect}
        aria-label={`Show ${name}`}
        aria-current={active ? "true" : undefined}
        className="absolute inset-0 rounded-xl outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-sky-400"
      />
    </div>
  );
}

function ViewerStage({ item }: { item: GalleryItem }) {
  const { name, kind, src, previewUrl } = item;

  if (kind === "docx" && previewUrl) {
    return <iframe src={previewUrl} title={`Preview of ${name}`} sandbox="" className="h-full w-full max-w-5xl rounded-xl border-0 bg-zinc-100 shadow-2xl" />;
  }
  if (!src) {
    return (
      <span className="text-white/70">
        <Spinner className="h-8 w-8" />
      </span>
    );
  }
  if (kind === "image") return <ViewerImage src={src} item={item} />;
  if (kind === "video") return <ViewerVideo src={src} item={item} />;
  if (kind === "audio") return <ViewerAudio src={src} item={item} />;
  if (kind === "pdf") return <ViewerPdf src={src} item={item} />;
  if (kind === "text") return <ViewerText src={src} item={item} />;
  return <NoPreview item={item} />;
}

function NoPreview({ item, message }: { item: GalleryItem; message?: string }) {
  const { name, kind, openUrl, downloadUrl } = item;
  return (
    <div className="flex max-w-sm flex-col items-center gap-4 rounded-2xl bg-white/5 px-8 py-10 text-center ring-1 ring-white/10">
      <FileBadge kind={kind} fileName={name} size="lg" />
      <div>
        <p className="break-all text-base font-semibold">{name}</p>
        <p className="mt-1 text-sm text-white/60">
          {message ?? (canPreviewKind(kind) && kind !== "docx" ? "This file couldn't be shown here." : `${attachmentTypeLabel(kind, name)} files can't be shown here.`)}
        </p>
      </div>
      <div className="flex flex-wrap justify-center gap-2">
        {downloadUrl ? (
          <a
            href={downloadUrl}
            download={name}
            className="inline-flex items-center gap-2 rounded-xl bg-white px-4 py-2 text-sm font-semibold text-zinc-950 transition hover:bg-zinc-200"
          >
            <Icon path={DOWNLOAD_PATH} />
            Download
          </a>
        ) : null}
        {openUrl ? (
          <a
            href={openUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-2 rounded-xl px-4 py-2 text-sm font-semibold text-white ring-1 ring-white/25 transition hover:bg-white/10"
          >
            <Icon path={EXTERNAL_PATH} />
            Open in new tab
          </a>
        ) : null}
      </div>
    </div>
  );
}

function ViewerImage({ src, item }: { src: string; item: GalleryItem }) {
  const [zoomed, setZoomed] = useState(false);
  const [state, setState] = useState<"loading" | "shown" | "failed">("loading");

  // Not every browser shows every kind, such as an iPhone's HEIC photos.
  if (state === "failed") return <NoPreview item={item} />;
  return (
    <div className={`relative flex h-full w-full ${zoomed ? "overflow-auto" : "items-center justify-center"}`}>
      {state === "loading" ? (
        <span className="absolute inset-0 flex items-center justify-center text-white/70">
          <Spinner className="h-8 w-8" />
        </span>
      ) : null}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={src}
        alt={item.name}
        onLoad={() => setState("shown")}
        onError={() => setState("failed")}
        onClick={() => setZoomed((value) => !value)}
        className={`select-none rounded-lg shadow-2xl transition-opacity duration-200 ${state === "shown" ? "opacity-100" : "opacity-0"} ${
          zoomed ? "m-auto max-h-none max-w-none cursor-zoom-out" : "max-h-full max-w-full cursor-zoom-in object-contain"
        }`}
      />
    </div>
  );
}

function ViewerAudio({ src, item }: { src: string; item: GalleryItem }) {
  const [failed, setFailed] = useState(false);
  if (failed) return <NoPreview item={item} message="This can't play in this browser. Download it to listen to it in another app." />;
  return (
    <div className="flex w-full max-w-md flex-col items-center gap-6 rounded-2xl bg-white/5 px-6 py-10 ring-1 ring-white/10">
      <FileBadge kind={item.kind} fileName={item.name} size="lg" />
      <audio src={src} controls autoPlay aria-label={item.name} onError={() => setFailed(true)} className="w-full" />
    </div>
  );
}

/**
 * Plays the original file at full quality. Stored files come from short-lived
 * signed URLs, so a failed load is retried with a fresh URL, resuming where it
 * stopped.
 */
function ViewerVideo({ src, item }: { src: string; item: GalleryItem }) {
  const [attempt, setAttempt] = useState(0);
  const [failed, setFailed] = useState(false);
  const resumeAt = useRef(0);
  const canRetry = !src.startsWith("blob:");
  const url = attempt === 0 || !canRetry ? src : `${src}${src.includes("?") ? "&" : "?"}retry=${attempt}`;

  if (failed) {
    return <NoPreview item={item} message="This video can't play in this browser. Download it to watch it in a video player." />;
  }

  return (
    <video
      key={url}
      src={url}
      controls
      autoPlay
      playsInline
      preload="auto"
      onLoadedMetadata={(event) => {
        if (resumeAt.current > 0) event.currentTarget.currentTime = resumeAt.current;
      }}
      onError={(event) => {
        const error = event.currentTarget.error;
        const unsupported = error?.code === MediaError.MEDIA_ERR_DECODE;
        if (canRetry && !unsupported && attempt < 2) {
          resumeAt.current = event.currentTarget.currentTime || resumeAt.current;
          setAttempt((value) => value + 1);
        } else {
          setFailed(true);
        }
      }}
      className="max-h-full max-w-full rounded-xl bg-black shadow-2xl outline-none"
    />
  );
}

function ViewerPdf({ src, item }: { src: string; item: GalleryItem }) {
  const title = item.name;
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null);
  const [aspect, setAspect] = useState(0.77);
  const [failed, setFailed] = useState(item.size > PDF_IN_MEMORY_BYTES);
  const [fitWidth, setFitWidth] = useState(0);
  const [zoom, setZoom] = useState(1);

  useEffect(() => {
    if (failed) return;
    let cancelled = false;
    loadPdfDocument(src)
      .then(async (loaded) => {
        const firstAspect = await pdfPageAspect(loaded, 1);
        if (cancelled) return;
        setAspect(firstAspect);
        setDoc(loaded);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [failed, src]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    // Fit pages to the width, up to a comfortable reading width.
    const update = () => setFitWidth(Math.max(240, Math.min(container.clientWidth - 32, 960)));
    update();
    const observer = new ResizeObserver(update);
    observer.observe(container);
    return () => observer.disconnect();
  }, []);

  if (failed) {
    // pdf.js couldn't load it, or it's too big to: the browser's own PDF viewer.
    return <iframe src={src} title={title} className="h-full w-full max-w-5xl rounded-xl border-0 bg-white shadow-2xl" />;
  }

  const pageWidth = Math.round(fitWidth * zoom);

  return (
    <div className="relative h-full w-full">
      {/* Focusable, so keyboard users can scroll the pages (canvases can't take focus). */}
      <div
        ref={containerRef}
        tabIndex={0}
        role="region"
        aria-label={`Pages of ${title}`}
        className="h-full w-full overflow-auto outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-white/70"
      >
        {doc && fitWidth > 0 ? (
          <div className="flex min-w-fit flex-col items-center gap-4 p-4">
            {Array.from({ length: doc.numPages }, (_, pageIndex) => (
              <PdfPage key={pageIndex} doc={doc} pageNumber={pageIndex + 1} width={pageWidth} aspect={aspect} />
            ))}
          </div>
        ) : (
          <div className="flex h-full items-center justify-center text-white/70">
            <Spinner className="h-8 w-8" />
          </div>
        )}
      </div>
      {doc ? (
        <div className="absolute bottom-4 left-1/2 flex -translate-x-1/2 items-center gap-1 rounded-full bg-zinc-900/90 px-2 py-1 text-sm shadow-xl ring-1 ring-white/15">
          <button
            type="button"
            onClick={() => setZoom((value) => Math.max(0.5, value - 0.25))}
            className="h-8 w-8 rounded-full text-lg leading-none hover:bg-white/10"
            aria-label="Zoom out"
          >
            −
          </button>
          <button
            type="button"
            onClick={() => setZoom(1)}
            className="min-w-14 rounded-full px-2 py-1 text-xs font-semibold tabular-nums hover:bg-white/10"
            aria-label={`Fit page, zoom ${Math.round(zoom * 100)}%`}
          >
            {Math.round(zoom * 100)}%
          </button>
          <button
            type="button"
            onClick={() => setZoom((value) => Math.min(3, value + 0.25))}
            className="h-8 w-8 rounded-full text-lg leading-none hover:bg-white/10"
            aria-label="Zoom in"
          >
            +
          </button>
          <span className="px-2 text-xs text-white/60">
            {doc.numPages} page{doc.numPages === 1 ? "" : "s"}
          </span>
        </div>
      ) : null}
    </div>
  );
}

function PdfPage({ doc, pageNumber, width, aspect }: { doc: PDFDocumentProxy; pageNumber: number; width: number; aspect: number }) {
  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const near = useNearViewport(wrapperRef);
  const [rendered, setRendered] = useState(false);

  useEffect(() => {
    if (!near || !canvasRef.current || width <= 0) return;
    let cancelled = false;
    let task: RenderTask | null = null;
    // Wait for zoom clicks to settle before redrawing.
    const timer = window.setTimeout(async () => {
      try {
        task = await renderPdfPage(doc, pageNumber, canvasRef.current!, width);
        if (cancelled) {
          task.cancel();
          return;
        }
        await task.promise;
        if (!cancelled) setRendered(true);
      } catch {
        // A cancelled render rejects; a newer one replaces it.
      }
    }, 120);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      task?.cancel();
    };
  }, [doc, near, pageNumber, width]);

  return (
    <div
      ref={wrapperRef}
      className="relative shrink-0 overflow-hidden rounded-md bg-white shadow-2xl"
      style={{ width, aspectRatio: rendered ? undefined : String(aspect) }}
    >
      <canvas ref={canvasRef} className="block w-full" aria-label={`Page ${pageNumber}`} />
      {!rendered ? (
        <span className="absolute inset-0 flex items-center justify-center text-zinc-400">
          <Spinner />
        </span>
      ) : null}
    </div>
  );
}

/** The start of a text file, however long it is, without reading the rest. */
async function readStart(response: Response) {
  const reader = response.body?.getReader();
  const decoder = new TextDecoder();
  let text = "";
  while (reader && text.length <= TEXT_PREVIEW_LIMIT) {
    const { done, value } = await reader.read();
    if (done) return { text: text + decoder.decode(), truncated: false };
    text += decoder.decode(value, { stream: true });
  }
  await reader?.cancel();
  return { text: text.slice(0, TEXT_PREVIEW_LIMIT), truncated: true };
}

function ViewerText({ src, item }: { src: string; item: GalleryItem }) {
  const [content, setContent] = useState<{ text: string; truncated: boolean } | null>(null);
  const [failed, setFailed] = useState(false);
  const format = textFormat(item.name, item.type);

  useEffect(() => {
    let cancelled = false;
    fetch(src)
      .then(async (response) => {
        if (!response.ok) throw new Error(`Text request failed with ${response.status}`);
        const start = await readStart(response);
        if (!cancelled) setContent(start);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [src]);

  if (failed) return <NoPreview item={item} />;
  if (!content) {
    return (
      <span className="text-white/70">
        <Spinner className="h-8 w-8" />
      </span>
    );
  }

  let body: ReactNode;
  if (format === "csv") {
    const rows = parseCsv(content.text);
    const [header = [], ...rest] = rows;
    body = (
      <table className="min-w-full border-collapse text-left text-xs">
        <thead className="sticky top-0 bg-zinc-100 text-zinc-700">
          <tr>
            {header.map((cell, cellIndex) => (
              <th key={cellIndex} className="border-b border-zinc-200 px-3 py-2 font-semibold">
                {cell}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rest.map((row, rowIndex) => (
            <tr key={rowIndex} className="odd:bg-white even:bg-zinc-50">
              {row.map((cell, cellIndex) => (
                <td key={cellIndex} className="border-b border-zinc-100 px-3 py-1.5 text-zinc-800">
                  {cell}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    );
  } else {
    let text = content.text;
    if (format === "json" && !content.truncated) {
      try {
        text = JSON.stringify(JSON.parse(text), null, 2);
      } catch {
        // Show invalid JSON as it is.
      }
    }
    body = <pre className="whitespace-pre-wrap break-words p-5 font-mono text-[0.8125rem] leading-6 text-zinc-800">{text}</pre>;
  }

  return (
    <div className="flex max-h-full w-full max-w-5xl flex-col overflow-hidden rounded-xl bg-white shadow-2xl">
      <div
        tabIndex={0}
        role="region"
        aria-label={`Contents of ${item.name}`}
        className="min-h-0 flex-1 overflow-auto outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-sky-400"
      >
        {body}
      </div>
      {content.truncated ? (
        <p className="border-t border-zinc-200 bg-zinc-50 px-4 py-2 text-xs text-zinc-600">Showing the first 512 KB. Download the file to see all of it.</p>
      ) : null}
    </div>
  );
}
