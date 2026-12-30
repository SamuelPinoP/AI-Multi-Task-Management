import "server-only";

// The attachments' API behind both of its doors (#748), like the AI assistant's (src/lib/ai/agent-api.ts): the website's
// routes under src/app/api/attachments take the person and their browser from the session, and the Android app's under
// src/app/api/mobile/attachments take the person and their phone from the app's token. Each route checks who asks, then
// answers with one of these, so a file gets the same rules, limits and answers on a phone as in a browser. A device that
// was signed out meanwhile is null.
import { NextResponse } from "next/server";
import { readCheckIn, readNewAttachment } from "@/lib/attachments/core";
import { checkIn, type Device, onlyOnDevice } from "@/lib/attachments/mailbox";
import { readRecordingWords } from "@/lib/attachments/recordings";
import { addAttachment, changeRecordingWords, deleteAttachment } from "@/lib/attachments/server";
import { consumeRateLimit, rateLimitedResponse } from "@/lib/rate-limit";
import { RATE_LIMITS } from "@/lib/rate-limit-core";
import { type LiveScope, mergeLiveScopes } from "@/lib/realtime-core";
import { notifyLive } from "@/lib/realtime-server";
import type { WriteActor } from "@/lib/writes";

/** The Android app's connection, for what a phone does: that phone knows of it already, so it isn't told. */
type FromPhone = { phone?: string };

/** Tells the open pages and the phones a change to attached files concerns, except where it was made. */
function tellDevices(scope: LiveScope, from: FromPhone) {
  // An older version of the app doesn't show files, so its phone would sync for nothing.
  notifyLive(scope, "change", {}, { ...from, phones: "that keep files" });
}

const signedOut = () => NextResponse.json({ error: "Authentication required" }, { status: 401 });

function failed(problem: string, error: unknown) {
  console.error("attachments_api_failed", { problem, error });
  return NextResponse.json({ error: problem }, { status: 500 });
}

/**
 * Attaches a file to a note or a task (#743): its name, size and checksum, with a small preview. The file is on the
 * device that sends this, which gets a link to send it to the others with (`AttachAnswer`).
 */
export async function attachedFile(request: Request, actor: WriteActor, device: Device | null, from: FromPhone = {}) {
  if (!device) return signedOut();
  try {
    const input = readNewAttachment(await request.json().catch(() => null));
    if (!input) return NextResponse.json({ error: "That file can't be attached." }, { status: 400 });
    const limit = await consumeRateLimit(RATE_LIMITS.attachmentsUser, actor.id);
    if (!limit.allowed) return rateLimitedResponse("files", limit);

    const result = await addAttachment(actor, device, input);
    if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status });
    if (result.followUp.live) tellDevices(result.followUp.live, from);
    return NextResponse.json(result.value, { status: 201 });
  } catch (error) {
    return failed("Failed to attach the file", error);
  }
}

/**
 * Says what became of a recording's words (#783), once a device has written them or heard none: `{ recordingWords }`, and
 * `{ attachment }` back, as an `AttachmentView`. Asking twice, or late, answers what AI Multi has and changes nothing.
 */
export async function changedRecording(request: Request, actor: WriteActor, id: string, from: FromPhone = {}) {
  try {
    const words = readRecordingWords(await request.json().catch(() => null));
    if (!words) return NextResponse.json({ error: "AI Multi doesn't know what became of that recording's words." }, { status: 400 });
    const result = await changeRecordingWords(actor, id, words);
    if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status });
    if (result.followUp.live) tellDevices(result.followUp.live, from);
    return NextResponse.json({ attachment: result.value });
  } catch (error) {
    return failed("Failed to change the recording", error);
  }
}

/** Deletes an attachment for everyone; each device drops its copy of the file the next time it checks in. */
export async function deletedFile(actor: WriteActor, id: string, from: FromPhone = {}) {
  try {
    const result = await deleteAttachment(actor, id);
    if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status });
    if (result.followUp.live) tellDevices(result.followUp.live, from);
    return NextResponse.json(result.value);
  } catch (error) {
    return failed("Failed to delete the file", error);
  }
}

/**
 * A device checks in: it says which attached files it keeps and what it did with others (`CheckIn`), all in one request,
 * and gets everything it has to do (`CheckInAnswer`): files to download, to send and to delete. It does so when the
 * version of the files it's shown (`filesVersion`, `phoneFilesVersion`) isn't the one its last check-in answered, and
 * when it's done with what it was told.
 */
export async function checkedIn(request: Request, device: Device | null, from: FromPhone = {}) {
  if (!device) return signedOut();
  try {
    const said = readCheckIn(await request.json().catch(() => null));
    if (!said) return NextResponse.json({ error: "That isn't a list of files." }, { status: 400 });
    const limit = await consumeRateLimit(RATE_LIMITS.attachmentCheckInsUser, device.userId);
    if (!limit.allowed) return rateLimitedResponse("file updates", limit);

    const { answer, tell } = await checkIn(device, said);
    if (tell.length) tellDevices(mergeLiveScopes(tell), from);
    return NextResponse.json(answer);
  } catch (error) {
    return failed("Failed to update this device's files", error);
  }
}

/** The files only this device has, asked before signing out of it, which deletes them: `{ files: [{ id, name }] }`. */
export async function filesOnlyHere(device: Device | null) {
  if (!device) return signedOut();
  try {
    return NextResponse.json({ files: await onlyOnDevice(device) }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return failed("Failed to check this device's files", error);
  }
}
