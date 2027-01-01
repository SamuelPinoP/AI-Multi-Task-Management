import { requireApiUser } from "@/lib/auth";
import { NextResponse } from "next/server";
import { guestLimitResponse } from "@/lib/guest-limits";
import { createNoteOnce, parseNoteBody, trashNote, updateNote } from "@/lib/note-writes";
import { readNote } from "@/lib/workspace-lists";
import { runFollowUps } from "@/lib/writes";

type RouteContext = {
  params: Promise<{ id: string }>;
};

// The rules live in src/lib/note-writes.ts, which connected AI apps' changes use too (#479).

/** The IDs the note editor makes, with `crypto.randomUUID()`. */
const NEW_NOTE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** One note, for a page that writes in it without having it: the words of a recording that comes late (#802). */
export async function GET(_req: Request, context: RouteContext) {
  try {
    const user = await requireApiUser();
    if (!user) return NextResponse.json({ error: "Authentication required" }, { status: 401 });

    const note = await readNote(user.id, (await context.params).id);
    return note ? NextResponse.json(note) : NextResponse.json({ error: "Note not found" }, { status: 404 });
  } catch (error) {
    console.error("GET /api/notes/[id] error:", error);
    return NextResponse.json({ error: "Failed to load the note" }, { status: 500 });
  }
}

/**
 * Saves a new note under the ID its editor made (#782): the first time makes the note, and any after that change it. So one
 * that's sent again, because the answer never came or the tab closed too soon, is still one note.
 */
export async function PUT(req: Request, context: RouteContext) {
  try {
    const user = await requireApiUser();
    if (!user) return NextResponse.json({ error: "Authentication required" }, { status: 401 });

    const { id } = await context.params;
    if (!NEW_NOTE_ID.test(id)) return NextResponse.json({ error: "Invalid note id" }, { status: 400 });

    const body = await req.json();
    const parsed = parseNoteBody(body && typeof body === "object" ? body : {});
    if ("error" in parsed) return NextResponse.json({ error: parsed.error }, { status: 400 });

    let status = 200;
    let result = await updateNote(user, id, parsed.data);
    if (!result.ok && result.status === 404) {
      const guestLimit = await guestLimitResponse(user, "notes");
      if (guestLimit) return guestLimit;
      const made = await createNoteOnce(user, id, parsed.data);
      if (made) status = 201;
      // Sent twice at once, the other made it meanwhile. Or it's in the Trash, or someone else's, and stays not found.
      result = made ?? (await updateNote(user, id, parsed.data));
    }
    if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status });
    runFollowUps(user, [result.followUp]);
    return NextResponse.json(result.value, { status });
  } catch (error) {
    console.error("PUT /api/notes/[id] error:", error);
    return NextResponse.json({ error: "Failed to save note" }, { status: 500 });
  }
}

export async function PATCH(req: Request, context: RouteContext) {
  try {
    const user = await requireApiUser();
    if (!user)
      return NextResponse.json(
        { error: "Authentication required" },
        { status: 401 },
      );

    const { id } = await context.params;
    if (!id)
      return NextResponse.json(
        { error: "Note id is required" },
        { status: 400 },
      );

    const body = await req.json();
    const parsed = parseNoteBody(body && typeof body === "object" ? body : {});
    if ("error" in parsed) return NextResponse.json({ error: parsed.error }, { status: 400 });

    const result = await updateNote(user, id, parsed.data);
    if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status });
    runFollowUps(user, [result.followUp]);
    return NextResponse.json(result.value, { status: 200 });
  } catch (error) {
    console.error("PATCH /api/notes/[id] error:", error);
    return NextResponse.json(
      { error: "Failed to update note" },
      { status: 500 },
    );
  }
}

export async function DELETE(_req: Request, context: RouteContext) {
  try {
    const user = await requireApiUser();
    if (!user)
      return NextResponse.json(
        { error: "Authentication required" },
        { status: 401 },
      );

    const { id } = await context.params;
    if (!id)
      return NextResponse.json(
        { error: "Note id is required" },
        { status: 400 },
      );

    const result = await trashNote(user, id);
    if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status });
    runFollowUps(user, [result.followUp]);
    return NextResponse.json(
      { message: "Note moved to trash" },
      { status: 200 },
    );
  } catch (error) {
    console.error("DELETE /api/notes/[id] error:", error);
    return NextResponse.json(
      { error: "Failed to delete note" },
      { status: 500 },
    );
  }
}
