import { handleMcpRequest } from "@/server/mcp/server";
import { withRequestOrigin } from "@/server/telemetry/requestOrigin";

/** The MCP server, over Streamable HTTP (#275, ADR 0030). */
function handle(request: Request) {
  return withRequestOrigin({ surface: "mcp", route: () => "/api/mcp" }, () => handleMcpRequest(request));
}

export { handle as DELETE, handle as GET, handle as POST };
