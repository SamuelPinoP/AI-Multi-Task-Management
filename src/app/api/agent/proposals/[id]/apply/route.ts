import { appliedProposal } from "@/lib/ai/agent-api";
import { agentAccount } from "@/lib/ai/chat-history";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// New subtasks under a task with an estimate get theirs after the response (#540), with a 20-second deadline.
export const maxDuration = 60;

type RouteContext = { params: Promise<{ id: string }> };

/**
 * Applies the changes an AI answer proposed (#310) as the person who asked for them: only their
 * Apply button calls this, never the model. The body `{ "steps": [0, 2] }` names the changes they
 * ticked; what it answers is in `appliedProposal` (src/lib/ai/agent-api.ts).
 */
export async function POST(request: Request, context: RouteContext) {
  const { user, response } = await agentAccount();
  if (!user) return response;
  return appliedProposal(request, user, (await context.params).id);
}
