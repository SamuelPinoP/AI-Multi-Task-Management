import { NotesPage } from "@/components/notes/notes-page";
import { requirePageUser } from "@/lib/auth";
import { guestRoom } from "@/lib/guest-limits";
import { asSent, listNotes, listProjects } from "@/lib/workspace-lists";

/** Notes: the list and its editor. */
export default async function NotesRoute() {
  const user = await requirePageUser();
  const loadedAt = new Date().toISOString();
  const [notes, projects, room] = await Promise.all([listNotes(user.id), listProjects(user.id), guestRoom(user, "notes")]);
  return <NotesPage notes={asSent(notes)} projects={asSent(projects)} loadedAt={loadedAt} guestRoom={room} />;
}
