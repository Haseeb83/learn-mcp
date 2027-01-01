import { McpServer } from "@modelcontextprotocol/server";
import { SkillsExtension } from "@modelcontextprotocol/server/ext/skills";
import { createSkillSource } from "./skills/source.ts";
import type { TenantContext } from "./tenant.ts";
import { registerWidgets } from "./widgets.ts";
import { registerAddPolicyDocument } from "./tools/add-policy-document.ts";
import { registerAnswerBusinessQuestion } from "./tools/answer-business-question.ts";
import { registerBulkImport } from "./tools/bulk-import.ts";
import { registerCompanyMembers } from "./tools/company-members.ts";
import { registerCompanyPlaybook } from "./tools/company-playbook.ts";
import { registerCompanySettings } from "./tools/company-settings.ts";
import { registerCompareDesigns } from "./tools/compare-designs.ts";
import { registerCreateOrder } from "./tools/create-order.ts";
import { registerDescribeSchema } from "./tools/describe-schema.ts";
import { registerDraftOrder } from "./tools/draft-order.ts";
import { registerFindProducts } from "./tools/find-products.ts";
import { registerGetOrder } from "./tools/get-order.ts";
import { registerGetSalesSummary } from "./tools/get-sales-summary.ts";
import { registerListCompanyMembers } from "./tools/list-company-members.ts";
import { registerListOrders } from "./tools/list-orders.ts";
import { registerOpenOrderForm } from "./tools/open-order-form.ts";
import { registerSearchSalesPolicy } from "./tools/search-sales-policy.ts";

export type ServerOptions = {
	// The one tenant context for this request (src/tenant.ts): the verified
	// user, their company, current role, tier and database. Every tool,
	// resource and prompt gets it; none takes a company or user ID as input.
	tenant: TenantContext;
};

// Called by the handler on every request. Building the server here, not at
// module level, is what keeps the Worker stateless (book lesson 17.4), and
// means each server only ever serves one caller.
export function createServer({ tenant }: ServerOptions): McpServer {
	const server = new McpServer({ name: "learn-mcp-step-12", version: "1.0.0" });
	// Sales data, through forTenant: the company's own database (shared or
	// dedicated), one company per transaction, row-level security underneath.
	registerListOrders(server, tenant);
	registerGetOrder(server, tenant);
	registerGetSalesSummary(server, tenant);
	registerCreateOrder(server, tenant);
	registerOpenOrderForm(server, tenant);
	// A draft order kept in the user's UserState Durable Object between messages.
	registerDraftOrder(server, tenant);
	// Bulk CSV imports through the import queue, and their status.
	registerBulkImport(server, tenant);
	registerAnswerBusinessQuestion(server, tenant);
	registerDescribeSchema(server, tenant);
	registerCompareDesigns(server, tenant);
	// Search by meaning (pgvector), inside the company too.
	registerSearchSalesPolicy(server, tenant);
	registerFindProducts(server, tenant);
	registerAddPolicyDocument(server, tenant);
	// The company: settings (Neon, cached in KV) and members (D1). Admin-only
	// changes check the caller's current role on every call.
	registerCompanySettings(server, tenant);
	registerCompanyPlaybook(server, tenant);
	registerCompanyMembers(server, tenant);
	registerListCompanyMembers(server, tenant);
	// The React widgets the table, chart and form tools show (MCP Apps).
	registerWidgets(server);
	// Skills over MCP: the shared monthly-sales-review skill and this company's
	// own company-playbook skill. Lists and files depend on who is asking, so
	// no cache may share them between callers (cacheScope private, ttl 0).
	new SkillsExtension({ source: createSkillSource(tenant), cacheHint: { ttlMs: 0, cacheScope: "private" } }).attach(server);
	return server;
}
