import { TrashPage } from "@/components/trash/trash-page";
import { requirePageUser } from "@/lib/auth";
import { asSent, listTrash } from "@/lib/workspace-lists";

/** Trash: deleted notes, tasks and events, to restore. */
export default async function TrashRoute() {
  const user = await requirePageUser();
  const loadedAt = new Date().toISOString();
  const trash = await listTrash(user.id);
  return <TrashPage trash={asSent(trash)} loadedAt={loadedAt} />;
}
