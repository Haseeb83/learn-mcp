// Moves a company between tiers, as the shared database's owner. An operator's
// job: the Worker's role can read a company's tier but never change it.
//
//   npm run db:set-tier -- --email you@example.com --tier dedicated
//   npm run db:set-tier -- --org <orgId> --tier dedicated --binding HYPERDRIVE_ENTERPRISE
//   npm run db:set-tier -- --org <orgId> --tier shared
//
// It moves no data. Use it for a new company before it has data, or copy the
// company's rows to the new database first: once the tier changes, the Worker
// only looks in the new one.

import { parseArgs } from "node:util";
import pg from "pg";
import { orgOfEmail } from "./lib.mjs";

const { values } = parseArgs({
	options: {
		email: { type: "string" },
		org: { type: "string" },
		tier: { type: "string" },
		binding: { type: "string", default: "HYPERDRIVE_ENTERPRISE" },
	},
});
const orgId = values.org ?? (values.email ? orgOfEmail(values.email) : undefined);
if (!orgId || !["shared", "dedicated"].includes(values.tier ?? "")) {
	console.error("Usage: --email you@example.com (or --org <orgId>) --tier shared|dedicated [--binding HYPERDRIVE_ENTERPRISE]");
	process.exit(1);
}

const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
client.on("error", (error) => console.error(`Postgres connection error: ${error.message}`));
await client.connect();
try {
	await client.query("begin");
	await client.query("select set_config('app.tenant_id', $1, true)", [orgId]);
	if (values.tier === "shared") {
		// No row means the shared tier.
		await client.query("delete from tenants where org_id = $1", [orgId]);
	} else {
		await client.query(
			`insert into tenants (org_id, tier, database_binding) values ($1, 'dedicated', $2)
			on conflict (org_id) do update set tier = excluded.tier, database_binding = excluded.database_binding`,
			[orgId, values.binding],
		);
	}
	await client.query("commit");
	console.log(`Company ${orgId} is now on the ${values.tier} tier${values.tier === "dedicated" ? ` (${values.binding})` : ""}.`);
} finally {
	await client.end();
}
