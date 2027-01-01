import { env } from "cloudflare:workers";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { forTenant, logDbError } from "../db.ts";
import { checkRateLimit } from "../rate-limit.ts";
import { type TenantContext, tenantKey } from "../tenant.ts";
import { GET_SETTINGS_SQL, UPSERT_SETTINGS_SQL } from "./order-queries.ts";
import { toolError } from "./tool-result.ts";

// Per-company settings. The source of truth is Neon (company_settings, under
// row-level security, in the company's own database); a copy is cached in
// Workers KV under org:<orgId>:settings so most reads skip the database. An
// update writes Neon, then deletes the cached copy. KV is eventually consistent,
// so another location can serve the old settings for up to about a minute.

const Settings = z.object({
	currency: z.string(),
	fiscal_year_start_month: z.number().int(),
	sales_threshold: z.number(),
	updated_at: z.string().nullable(),
});
type Settings = z.infer<typeof Settings>;

const DEFAULTS: Settings = { currency: "PKR", fiscal_year_start_month: 7, sales_threshold: 100000, updated_at: null };
const CACHE_SECONDS = 300;

function describe(settings: Settings): string {
	const month = new Date(Date.UTC(2026, settings.fiscal_year_start_month - 1, 1)).toLocaleString("en", { month: "long", timeZone: "UTC" });
	return `Currency ${settings.currency}; the fiscal year starts in ${month}; orders of ${settings.currency} ${settings.sales_threshold} or more count as large.${settings.updated_at ? ` Last changed ${settings.updated_at}.` : " These are the defaults; no admin has changed them."}`;
}

async function loadSettings(tenant: TenantContext): Promise<Settings> {
	const key = tenantKey(tenant, "settings");
	const cached = await env.CACHE.get<Settings>(key, "json");
	if (cached) return cached;
	const row = await forTenant(tenant, async (db) => (await db.query<Settings>(GET_SETTINGS_SQL, [tenant.orgId])).rows[0], { readOnly: true });
	const settings = row ?? DEFAULTS;
	await env.CACHE.put(key, JSON.stringify(settings), { expirationTtl: CACHE_SECONDS });
	return settings;
}

const UpdateSettingsInput = z
	.object({
		currency: z
			.string()
			.trim()
			.toUpperCase()
			.regex(/^[A-Z]{3}$/, "Use a three-letter currency code, such as PKR or USD.")
			.optional()
			.describe("The currency figures are reported in, as a three-letter code such as PKR."),
		fiscal_year_start_month: z.number().int().min(1).max(12).optional().describe("The month the fiscal year starts, 1 (January) to 12 (December)."),
		sales_threshold: z.number().min(0).max(1_000_000_000).optional().describe("Orders worth at least this much count as large."),
	})
	.refine((input) => Object.values(input).some((value) => value !== undefined), { message: "Give at least one setting to change." });

export function registerCompanySettings(server: McpServer, tenant: TenantContext): void {
	server.registerTool(
		"get_company_settings",
		{
			title: "Read company settings",
			description: "Read the company's settings: its reporting currency, the month its fiscal year starts, and the threshold above which an order counts as large.",
			inputSchema: z.object({}),
			outputSchema: Settings,
			annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
		},
		async () => {
			try {
				const settings = await loadSettings(tenant);
				return { content: [{ type: "text", text: describe(settings) }], structuredContent: settings };
			} catch (error) {
				logDbError("get_company_settings", error);
				return toolError("The settings couldn't be read. Try again in a moment.");
			}
		},
	);

	server.registerTool(
		"update_company_settings",
		{
			title: "Change company settings",
			description:
				"Change one or more of the company's settings (currency, fiscal year start month, large-order threshold). Only company admins may; for anyone else it returns an error saying so. Settings not given are left as they are.",
			inputSchema: UpdateSettingsInput,
			outputSchema: Settings,
			// Overwrites the old values, but setting the same values twice changes nothing.
			annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
		},
		async ({ currency, fiscal_year_start_month, sales_threshold }) => {
			const limited = await checkRateLimit(tenant);
			if (limited) return limited;
			// The role is the caller's current role, read for this request.
			if (tenant.role !== "admin") {
				return toolError(
					`403 Forbidden: only company admins can change the company's settings, and your role in this company is ${tenant.role}. Ask an admin of your company.`,
				);
			}
			try {
				const settings = await forTenant(tenant, async (db) => {
					await db.query(UPSERT_SETTINGS_SQL, [tenant.orgId, currency ?? null, fiscal_year_start_month ?? null, sales_threshold ?? null, tenant.userId]);
					return (await db.query<Settings>(GET_SETTINGS_SQL, [tenant.orgId])).rows[0]!;
				});
				// Clear the cached copy, so the next read comes from Neon.
				await env.CACHE.delete(tenantKey(tenant, "settings"));
				return { content: [{ type: "text", text: `Settings saved. ${describe(settings)}` }], structuredContent: settings };
			} catch (error) {
				logDbError("update_company_settings", error);
				return toolError("The settings weren't saved. Try again in a moment.");
			}
		},
	);
}
