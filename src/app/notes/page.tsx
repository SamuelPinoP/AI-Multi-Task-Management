import { NotesPage } from "@/components/notes/notes-page";
import { requirePageUser } from "@/lib/auth";
import { asSent, listNotes, listProjects } from "@/lib/workspace-lists";

/** Notes: the list and its editor. */
export default async function NotesRoute() {
  const user = await requirePageUser();
  const loadedAt = new Date().toISOString();
  const [notes, projects] = await Promise.all([listNotes(user.id), listProjects(user.id)]);
  return <NotesPage notes={asSent(notes)} projects={asSent(projects)} loadedAt={loadedAt} />;
}
