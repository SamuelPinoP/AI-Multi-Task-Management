import { handleMcpRequest } from "@/lib/mcp/server";

// AI Multi's MCP server (#478), for AI apps such as Claude, ChatGPT, Codex and Cursor. Off unless
// MCP_ENABLED is "true"; see src/lib/mcp/handler.ts. Stateless Streamable HTTP: apps POST
// JSON-RPC, and GET and DELETE (sessions, in the 2025 protocol) answer 405.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// A change may wait up to PHONE_PUSH_WINDOW_MS after the response to tell the person's phones (#689).
export const maxDuration = 60;

export { handleMcpRequest as DELETE, handleMcpRequest as GET, handleMcpRequest as POST };
