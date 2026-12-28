import { createMcpHandler } from "agents/mcp/server";
import { createServer } from "./server.ts";

// Created once, when the Worker starts. The handler holds no request data:
// for every request it calls the factory to build a fresh McpServer, so
// concurrent requests never share state.
//
// After a note is created or deleted, the server tells clients the resource
// list changed through the handler's notify controls. They publish on an
// in-memory channel, so only clients with a subscriptions/listen stream open
// on this same copy of the Worker hear it. That is fine here: the notice is a
// hint to re-list, and step 11 moves shared state to Durable Objects.
const mcpHandler = createMcpHandler(() =>
	createServer({ onNotesChanged: () => mcpHandler.notify.resourcesChanged() }),
);

export default {
	fetch(request, env, ctx): Promise<Response> | Response {
		const url = new URL(request.url);
		if (url.pathname === "/mcp") {
			return mcpHandler(request, env, ctx);
		}
		return new Response("Not found. The MCP endpoint is /mcp.", { status: 404 });
	},
} satisfies ExportedHandler;
