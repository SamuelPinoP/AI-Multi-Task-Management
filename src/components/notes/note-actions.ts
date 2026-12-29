import { copyText } from "@/components/copy-text";
import { toast } from "@/components/ui/toaster";
import { taskFromSelection } from "@/lib/note-links";
import { notePath } from "@/lib/note-page";
import { notifyWorkspaceChanged, openGuestSignupFor } from "@/lib/workspace-events";
import type { Note } from "./use-note-editor";

// What a note's page and its side sheet do besides changing the text (#782). Each says how it went.

const UNTITLED = "Untitled note";

function say(error: unknown, otherwise: string) {
  // fetch rejects with a TypeError when there's no connection.
  toast.error(error instanceof Error && !(error instanceof TypeError) ? error.message : otherwise);
}

async function send<Answer>(address: string, method: string, body: unknown, otherwise: string) {
  const response = await fetch(address, { method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  const answer = (await response.json().catch(() => null)) as (Answer & { error?: string }) | null;
  // A guest past a limit gets the sign-up pop-up instead (#458).
  if (openGuestSignupFor(answer)) return null;
  if (!response.ok || !answer) throw new Error(answer?.error ?? otherwise);
  return answer;
}

/** Moves a note to the Trash. The toast's Undo takes it out again, and then `onRestored` runs. */
export async function moveNoteToTrash(note: { id: string; title: string }, onRestored: () => void) {
  const description = note.title.trim() || UNTITLED;
  try {
    if (!(await send(`/api/notes/${note.id}`, "DELETE", undefined, "Could not delete the note."))) return false;
  } catch (error) {
    say(error, "Could not delete the note.");
    return false;
  }
  notifyWorkspaceChanged();
  const undo = async () => {
    try {
      if (!(await send("/api/trash", "PATCH", { type: "note", id: note.id }, "Could not undo."))) return;
      notifyWorkspaceChanged();
      onRestored();
    } catch (error) {
      say(error, "Could not undo.");
    }
  };
  toast.success("Moved to Trash", { description, action: { label: "Undo", onClick: () => void undo() } });
  return true;
}

/** Makes a task from the words marked in a note, tied to it (SMART-05). Answers whether it's there. */
export async function makeTaskFrom(noteId: string, words: string, onView: (taskId: string) => void) {
  const draft = taskFromSelection(words);
  try {
    const task = await send<{ id: string }>("/api/tasks", "POST", { ...draft, noteId }, "Could not create the task.");
    if (!task) return false;
    notifyWorkspaceChanged();
    toast.success("Task created", { description: draft.title, action: { label: "View", onClick: () => onView(task.id) } });
    return true;
  } catch (error) {
    say(error, "Could not create the task.");
    return false;
  }
}

/** Makes the note that a [[link]] names, in the project of the note it's in. */
export async function makeNamedNote(title: string, projectId: string | null) {
  try {
    const note = await send<Note>("/api/notes", "POST", { title, content: "", projectId }, "Could not create the note.");
    if (note) notifyWorkspaceChanged();
    return note;
  } catch (error) {
    say(error, "Could not create the note.");
    return null;
  }
}

/** Gives a note that has files but no words left the name of its first file, so it stays. */
export function nameNote(id: string, title: string) {
  return send<Note>(`/api/notes/${id}`, "PATCH", { title }, "Could not save the note.").catch(() => null);
}

/** Who can open the link to a note: the people in its project, or only its owner. */
function whoCanOpen(project: { name: string } | null) {
  return project ? `People in ${project.name} can open it.` : "Only you can open it. In a project, its people can too.";
}

export function copyNoteLink(id: string, project: { name: string } | null) {
  return copyText(`${window.location.origin}${notePath(id)}`, "Link copied", whoCanOpen(project));
}

/** Sends a link to a note: with the phone's own list of apps and people, or by copying it where there's none. */
export async function shareNote({ id, title }: { id: string; title: string }, project: { name: string } | null) {
  // A computer's browser may have a list like that too, but there people paste links.
  if (!navigator.share || !window.matchMedia("(pointer: coarse)").matches) return copyNoteLink(id, project);
  try {
    await navigator.share({ title: title.trim() || UNTITLED, url: `${window.location.origin}${notePath(id)}` });
    if (!project) toast.info("Only you can open this link", { description: "Put the note in a project, and its people can too." });
  } catch (error) {
    // They closed the list. Or the browser wants a new tap, as after a save that took long.
    if (error instanceof DOMException && error.name === "AbortError") return;
    if (error instanceof DOMException && error.name === "NotAllowedError") toast.info("The note is saved. Tap Share again to send its link.");
    else await copyNoteLink(id, project);
  }
}

/** The note whose own page was just opened from the side sheet. */
let ownPageOf: string | null = null;

/** Opens the note's own page, to go on writing there. */
export function openOwnPage(router: { push: (path: string) => void }, id: string) {
  ownPageOf = id;
  router.push(notePath(id));
}

/** Whether the note's own page takes the keyboard: opened to go on writing, and not by its link, to be read. */
export const opensToWrite = (id: string) => ownPageOf === id;

export function forgetOwnPage() {
  ownPageOf = null;
}
