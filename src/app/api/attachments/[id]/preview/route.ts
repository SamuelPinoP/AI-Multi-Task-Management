import { NextResponse } from "next/server";
import { attachmentPreview } from "@/lib/attachments/server";
import { requireApiUser } from "@/lib/auth";

type RouteContext = { params: Promise<{ id: string }> };

/** The small picture shown for an attachment until its file is on the device (#743). It never changes, so browsers keep it. */
export async function GET(_req: Request, context: RouteContext) {
  const user = await requireApiUser();
  if (!user) return NextResponse.json({ error: "Authentication required" }, { status: 401 });

  const { id } = await context.params;
  const preview = await attachmentPreview(user.id, id);
  if (!preview) return NextResponse.json({ error: "Preview not found" }, { status: 404 });
  return new Response(preview.bytes, {
    headers: {
      "Content-Type": preview.type,
      "Cache-Control": "private, max-age=31536000, immutable",
      // The type was read from the bytes when it was saved; never let a browser guess another.
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; sandbox",
    },
  });
}
