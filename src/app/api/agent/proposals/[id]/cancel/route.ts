import { cancelledProposal } from "@/lib/ai/agent-api";
import { agentAccount } from "@/lib/ai/chat-history";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ id: string }> };

/**
 * Cancels the changes an AI answer proposed (#310); nothing changes. Answers `{ proposal }`, or
 * `{ error, proposal }` when it isn't pending any more (409) or isn't the person's (404).
 */
export async function POST(_request: Request, context: RouteContext) {
  const { user, response } = await agentAccount();
  if (!user) return response;
  return cancelledProposal(user.id, (await context.params).id);
}
