import { McpServer } from "@modelcontextprotocol/server";
import type { Identity } from "./auth/identity.ts";
import { registerAnswerBusinessQuestion } from "./tools/answer-business-question.ts";
import { registerCompareDesigns } from "./tools/compare-designs.ts";
import { registerCreateOrder } from "./tools/create-order.ts";
import { registerDescribeSchema } from "./tools/describe-schema.ts";
import { registerGetSalesSummary } from "./tools/get-sales-summary.ts";
import { registerListCompanyMembers } from "./tools/list-company-members.ts";
import { registerListOrders } from "./tools/list-orders.ts";

export type ServerOptions = {
	// The verified caller: user, company and current role, resolved by the
	// Worker from the access token and D1. Tools never take these as input.
	identity: Identity;
};

// Called by the handler on every request. Building the server here, not at
// module level, is what keeps the Worker stateless (book lesson 17.4), and
// means each server only ever serves one caller.
export function createServer({ identity }: ServerOptions): McpServer {
	const server = new McpServer({ name: "learn-mcp-step-06", version: "1.0.0" });
	// Sales data in Neon, through forTenant: one company per transaction, with
	// row-level security underneath.
	registerListOrders(server, identity);
	registerGetSalesSummary(server, identity);
	registerCreateOrder(server, identity);
	registerAnswerBusinessQuestion(server, identity);
	registerDescribeSchema(server, identity);
	registerCompareDesigns(server, identity);
	// Admin-only: checks the caller's role on every call.
	registerListCompanyMembers(server, identity);
	return server;
}
