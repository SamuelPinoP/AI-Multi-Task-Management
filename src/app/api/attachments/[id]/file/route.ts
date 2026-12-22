import { NextResponse } from "next/server";
import { visibleAttachmentWhere } from "@/lib/attachments/items";
import { thisDevice } from "@/lib/attachments/mailbox";
import { localWaitingFiles, waitsInFolder } from "@/lib/attachments/waiting-files";
import { requireApiUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";

type RouteContext = { params: Promise<{ id: string }> };

// Stands in for the R2 bucket where there's none, in development and the e2e tests (src/lib/attachments/waiting-files.ts).
// In production devices use the bucket's own links, and this answers 404.
const NOT_FOUND = { error: "File not found" };

/** Takes a file's bytes from the device that has the link to send it. */
export async function PUT(req: Request, context: RouteContext) {
  const user = await requireApiUser();
  if (!user) return NextResponse.json({ error: "Authentication required" }, { status: 401 });

  const { id } = await context.params;
  const device = waitsInFolder() ? await thisDevice(user.id) : null;
  const file = device && (await prisma.waitingFile.findFirst({ where: { attachmentId: id, deviceId: device.id, storedAt: null, sendBy: { gt: new Date() } } }));
  if (!file) return NextResponse.json(NOT_FOUND, { status: 404 });
  const bytes = new Uint8Array(await req.arrayBuffer());
  if (bytes.length !== file.size) return NextResponse.json({ error: "That isn't the file the link is for." }, { status: 403 });
  await localWaitingFiles.write(file.key, bytes);
  return new Response(null, { status: 200 });
}

/** Gives a waiting file's bytes to someone who gets the files of what it's attached to. */
export async function GET(_req: Request, context: RouteContext) {
  const user = await requireApiUser();
  if (!user) return NextResponse.json({ error: "Authentication required" }, { status: 401 });

  const { id } = await context.params;
  const file = waitsInFolder()
    ? await prisma.waitingFile.findFirst({ where: { storedAt: { not: null }, attachment: { AND: [{ id }, visibleAttachmentWhere(user.id)] } } })
    : null;
  const bytes = file && (await localWaitingFiles.read(file.key));
  if (!bytes) return NextResponse.json(NOT_FOUND, { status: 404 });
  return new Response(new Uint8Array(bytes), { headers: { "Content-Type": "application/octet-stream", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });
}
