import "server-only";

// The AI assistant's API behind both of its doors (#715): the web's routes under src/app/api/agent take
// the person from the browser's session, and the Android app's under src/app/api/mobile/agent from the
// app's token. Each route checks who asks and reads its request, then answers with one of these, so a
// question, a chat or a proposal gets the same rules, limits and answers wherever it comes from. The app's
// side of the contract is its ARCHITECTURE.md, "The assistant's API".
import { NextResponse } from "next/server";
import { MAX_MESSAGES, type ChatRequest } from "@/lib/ai/chat";
import { chatToContinue, deleteChat, listChats, openChat, renameChat } from "@/lib/ai/chat-history";
import { CHAT_FULL_MESSAGE, CHAT_NOT_FOUND_MESSAGE, parseChatTitle } from "@/lib/ai/chat-history-core";
import { AI_NOTICE_VERSION, hasAcceptedNotice, noticeDetails, NOTICE_REQUIRED_MESSAGE, parseNoticeAgreement } from "@/lib/ai/notice";
import { parseApplyRequest } from "@/lib/ai/proposals-core";
import { applyProposal, cancelProposal } from "@/lib/ai/proposals-server";
import { streamAgentChat } from "@/lib/ai/server";
import { signInOrigin } from "@/lib/mcp/oauth";
import { prisma } from "@/lib/prisma";
import { consumeRateLimit, rateLimitedResponse } from "@/lib/rate-limit";
import { RATE_LIMITS } from "@/lib/rate-limit-core";
import { changeOrigin, type WriteActor } from "@/lib/writes";

const NO_STORE = { "Cache-Control": "no-store" };

// Another person's chat gets exactly this too, so nobody can tell it exists.
const chatNotFound = () => NextResponse.json({ error: CHAT_NOT_FOUND_MESSAGE }, { status: 404 });

/** The data notice, with the address of the Privacy Policy on this server, for an answer that needs an agreement first. */
function currentNotice(request: Request) {
  return noticeDetails(signInOrigin(process.env, request.headers, request.url));
}

/** Names and codes only: a database error's message can quote what was written. */
function describe(error: unknown) {
  return {
    error: error instanceof Error ? error.name : "UnknownError",
    code: typeof (error as { code?: unknown })?.code === "string" ? (error as { code: string }).code : null,
  };
}

/**
 * Answers a question (#307) as a stream of JSON lines (`ChatEvent` in src/lib/ai/chat.ts), once the person
 * has agreed to the data notice: until then it's 403 with the notice, and nothing of theirs goes to a model.
 * The rate limit, the daily caps and the chat it continues (#452) are the person's, whichever door it came
 * through. `timeZone` decides what "today" is: the phone sends its own; the web's is the browser's cookie.
 */
export async function answerQuestion({
  request,
  userId,
  question,
  timeZone,
}: {
  request: Request;
  userId: string;
  question: ChatRequest;
  timeZone?: string;
}) {
  const account = await prisma.user.findUnique({ where: { id: userId }, select: { aiNoticeAcceptedAt: true } });
  if (!hasAcceptedNotice(account?.aiNoticeAcceptedAt)) {
    return NextResponse.json({ error: NOTICE_REQUIRED_MESSAGE, code: "notice_required", notice: currentNotice(request) }, { status: 403 });
  }

  const limit = await consumeRateLimit(RATE_LIMITS.agentChatUser, userId);
  if (!limit.allowed) return rateLimitedResponse("messages to the assistant", limit);

  const { chatId, message } = question;
  const chat = chatId ? await chatToContinue(userId, chatId) : null;
  if (chatId && !chat) return chatNotFound();
  if (chat && chat.messageCount + 2 > MAX_MESSAGES) return NextResponse.json({ error: CHAT_FULL_MESSAGE }, { status: 409 });

  return streamAgentChat({
    userId,
    question: message,
    chat,
    // The answer stops when the person goes away: a closed tab, or a phone that drops the connection.
    signal: request.signal,
    country: request.headers.get("x-vercel-ip-country"),
    timeZone,
  });
}

/** The person's chats (#452), the newest first: `{ chats: [{ id, title, updatedAt }] }`. */
export async function chatList(userId: string) {
  return NextResponse.json({ chats: await listChats(userId) }, { headers: NO_STORE });
}

/** One of the person's chats with its messages, oldest first (`StoredChat`); opening it starts its 90 days again. */
export async function openedChat(userId: string, chatId: string) {
  const chat = await openChat(userId, chatId);
  return chat ? NextResponse.json(chat, { headers: NO_STORE }) : chatNotFound();
}

/** Renames a chat: `{ title }`. Its place in the list stays the same. */
export async function renamedChat(request: Request, userId: string, chatId: string) {
  const parsed = parseChatTitle(await request.json().catch(() => null));
  if ("error" in parsed) return NextResponse.json({ error: parsed.error }, { status: 400 });
  const chat = await renameChat(userId, chatId, parsed.title);
  return chat ? NextResponse.json(chat) : chatNotFound();
}

/** Deletes a chat and its messages, for good. */
export async function deletedChat(userId: string, chatId: string) {
  return (await deleteChat(userId, chatId)) ? NextResponse.json({ deleted: true }) : chatNotFound();
}

/**
 * Agrees to the data notice (#307): `{ version }`, the AI_NOTICE_VERSION the person was shown. From then on
 * the assistant may send a model provider what each question needs. Another version answers 409 with the
 * notice of today, to show instead.
 */
export async function noticeAgreement(request: Request, userId: string) {
  const agreement = parseNoticeAgreement(await request.json().catch(() => null));
  if ("error" in agreement) {
    return NextResponse.json({ error: agreement.error, version: AI_NOTICE_VERSION, notice: currentNotice(request) }, { status: 409 });
  }
  const acceptedAt = new Date();
  await prisma.user.update({ where: { id: userId }, data: { aiNoticeAcceptedAt: acceptedAt } });
  return NextResponse.json({ accepted: true, version: AI_NOTICE_VERSION, acceptedAt: acceptedAt.toISOString() });
}

/**
 * Applies the changes an AI answer proposed (#310) as the person who asked for them: only their Apply calls
 * this, never the model. The body `{ "steps": [0, 2] }` names the changes they ticked, by index; with none,
 * all of them apply. Every one of those applies, or none does. Answers `{ proposal }`, applied, with links to
 * what changed. When it can't be applied, it answers `{ error, proposal }`, and nothing changed: a change
 * chosen without the new project or task it goes in (400, still pending), someone else's or a missing
 * proposal (404), or one already applied, cancelled or expired, or a change the app's rules refused (409).
 */
export async function appliedProposal(request: Request, person: WriteActor, proposalId: string, { phone = false }: { phone?: boolean } = {}) {
  const choice = parseApplyRequest(await request.text().catch(() => ""));
  if (!choice.ok) return NextResponse.json({ error: choice.error }, { status: 400 });
  try {
    const result = await applyProposal(person, proposalId, choice.steps, { ...changeOrigin(request), phone });
    if (!result.ok) return NextResponse.json({ error: result.error, proposal: result.proposal }, { status: result.status });
    return NextResponse.json({ proposal: result.proposal });
  } catch (error) {
    // The transaction rolled back.
    console.error("agent_proposal_apply_failed", describe(error));
    return NextResponse.json({ error: "Something went wrong on our side, and nothing was changed. Try again in a moment." }, { status: 500 });
  }
}

/**
 * Cancels the changes an AI answer proposed (#310); nothing changes. Answers `{ proposal }`, or
 * `{ error, proposal }` when it isn't pending any more (409) or isn't the person's (404).
 */
export async function cancelledProposal(userId: string, proposalId: string) {
  const result = await cancelProposal(userId, proposalId);
  if (!result.ok) return NextResponse.json({ error: result.error, proposal: result.proposal }, { status: result.status });
  return NextResponse.json({ proposal: result.proposal });
}
