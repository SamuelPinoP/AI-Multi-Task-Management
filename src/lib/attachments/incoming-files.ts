// Files people paste or drop on a page, for whatever on it takes files (#743). They're heard on the whole page: on a
// computer the AI's message box usually holds the keyboard, and a file dropped just beside its place would otherwise
// open in the tab instead of the app.
import { type RefObject, useEffect, useEffectEvent, useState } from "react";
import { fileExtension } from "@/lib/attachments/display";

/** The name browsers give a picture copied from a page or a screenshot. */
const COPIED_PICTURE = /^image\.(?:png|jpe?g|gif|webp)$/i;

/**
 * The files to take from a paste, or none when it's text: a table copied from a spreadsheet, say, comes with a picture
 * of itself. A copied file comes with its name as text, which still counts as the file. A picture without a name of its
 * own gets one that says when it was pasted.
 */
export function pastedFiles(files: readonly File[], text: string, now: Date) {
  const words = text.trim();
  if (words && words !== files.map((file) => file.name).join("\n")) return [];
  const two = (value: number) => String(value).padStart(2, "0");
  const when = `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())} ${two(now.getHours())}.${two(now.getMinutes())}.${two(now.getSeconds())}`;
  return files.map((file, index) =>
    COPIED_PICTURE.test(file.name) ? new File([file], `Pasted image ${when}${index ? ` (${index + 1})` : ""}${fileExtension(file.name)}`, { type: file.type }) : file,
  );
}

/** Whether something that happened at `target` is for `element`, rather than for a dialog over it. */
function isFor(element: Element | null, target: EventTarget | null) {
  if (!element) return false;
  const dialog = target instanceof Element ? target.closest("[role=dialog], [role=alertdialog]") : null;
  return !dialog || dialog.contains(element);
}

/** Takes the files pasted anywhere on the page, unless a dialog or another box on it takes them. */
export function usePastedFiles(place: RefObject<Element | null>, take: (files: File[]) => void, on: boolean) {
  const onPaste = useEffectEvent((event: ClipboardEvent) => {
    const data = event.clipboardData;
    if (event.defaultPrevented || !data?.files.length || !isFor(place.current, event.target)) return;
    const files = pastedFiles([...data.files], data.getData("text/plain"), new Date());
    if (files.length === 0) return;
    event.preventDefault();
    take(files);
  });
  useEffect(() => {
    if (!on) return;
    const listener = (event: ClipboardEvent) => onPaste(event);
    document.addEventListener("paste", listener);
    return () => document.removeEventListener("paste", listener);
  }, [on]);
}

/** Takes the files dropped anywhere on the page. Returns whether some are being dragged over it. */
export function useDroppedFiles(place: RefObject<Element | null>, take: (files: File[]) => void, on: boolean) {
  const [over, setOver] = useState(false);
  const onDrag = useEffectEvent((event: DragEvent) => {
    if (event.defaultPrevented || !event.dataTransfer?.types.includes("Files") || !isFor(place.current, event.target)) return;
    // Without this the browser opens the file in the tab.
    event.preventDefault();
    if (event.type === "drop") take([...event.dataTransfer.files]);
    else event.dataTransfer.dropEffect = "copy";
    setOver(event.type !== "drop");
  });
  useEffect(() => {
    if (!on) return;
    const listener = (event: DragEvent) => onDrag(event);
    // Out of the window, or given up with Esc.
    const leave = (event: DragEvent) => {
      if (event.relatedTarget === null) setOver(false);
    };
    document.addEventListener("dragover", listener);
    document.addEventListener("drop", listener);
    document.addEventListener("dragleave", leave);
    return () => {
      document.removeEventListener("dragover", listener);
      document.removeEventListener("drop", listener);
      document.removeEventListener("dragleave", leave);
      setOver(false);
    };
  }, [on]);
  return over;
}
