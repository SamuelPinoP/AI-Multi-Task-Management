import { NextResponse } from "next/server";
import { localWaitingFiles, readLocalLink, waitingFileKey, waitsInFolder } from "@/lib/attachments/waiting-files";

type RouteContext = { params: Promise<{ id: string }> };

// Stands in for the R2 bucket where there's none, in development and the e2e tests (src/lib/attachments/waiting-files.ts).
// Like the bucket, it asks for nothing but a link signed for this file and what's done with it, so a phone without the
// website's cookie can use it too. In production devices use the bucket's own links, and this answers 404.
const notFound = () => NextResponse.json({ error: "File not found" }, { status: 404 });
const notSigned = () => NextResponse.json({ error: "This link isn't for that, or it's too old." }, { status: 403 });

/** Takes a file's bytes, all of them. */
export async function PUT(req: Request, context: RouteContext) {
  if (!waitsInFolder()) return notFound();
  const { id } = await context.params;
  const link = readLocalLink("PUT", id, req.url);
  if (!link) return notSigned();
  const bytes = new Uint8Array(await req.arrayBuffer());
  if (bytes.length !== link.size) return NextResponse.json({ error: "That isn't the file the link is for." }, { status: 403 });
  await localWaitingFiles.write(waitingFileKey(id), bytes);
  return new Response(null, { status: 200 });
}

/** Gives a waiting file's bytes. */
export async function GET(req: Request, context: RouteContext) {
  if (!waitsInFolder()) return notFound();
  const { id } = await context.params;
  if (!readLocalLink("GET", id, req.url)) return notSigned();
  const bytes = await localWaitingFiles.read(waitingFileKey(id));
  if (!bytes) return notFound();
  return new Response(new Uint8Array(bytes), { headers: { "Content-Type": "application/octet-stream", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });
}
