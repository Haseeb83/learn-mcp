-- 0010: which database each company uses, and each company's settings.
--
-- tenants is read by the tenant router (src/tenant.ts) on every request: a
-- company with no row is on the shared tier (the shared database, kept apart by
-- row-level security); a row with tier 'dedicated' names the Hyperdrive binding
-- of the company's own Neon database. It only means something in the shared
-- database. Every database gets the same migrations, so the table exists in a
-- dedicated database too, empty and unused.
--
-- company_settings holds per-company settings. It lives with the company's
-- other data, so an enterprise company's settings are in its own database.

create table tenants (
	org_id text primary key,
	tier text not null default 'shared' check (tier in ('shared', 'dedicated')),
	-- The Worker binding for the company's database, such as HYPERDRIVE_ENTERPRISE.
	database_binding text not null default 'HYPERDRIVE' check (database_binding ~ '^HYPERDRIVE(_[A-Z0-9]+)*$'),
	created_at timestamptz not null default now(),
	-- A shared-tier company always uses the shared binding, a dedicated one never does.
	check ((tier = 'shared') = (database_binding = 'HYPERDRIVE'))
);

create table company_settings (
	org_id text primary key,
	currency text not null default 'PKR' check (currency ~ '^[A-Z]{3}$'),
	-- 1 to 12. Pakistan's fiscal year starts in July.
	fiscal_year_start_month integer not null default 7 check (fiscal_year_start_month between 1 and 12),
	-- Orders worth at least this much count as large, in the company's currency.
	sales_threshold numeric(12, 2) not null default 100000 check (sales_threshold >= 0),
	updated_at timestamptz not null default now(),
	updated_by text
);

-- The same row-level security as every business table (0007).
do $$
declare
	business_table text;
begin
	foreach business_table in array array['public.tenants', 'public.company_settings']
	loop
		execute format('alter table %s enable row level security', business_table);
		execute format('alter table %s force row level security', business_table);
		execute format(
			'create policy tenant_isolation on %s for all
				using (org_id = current_setting(''app.tenant_id'', true))
				with check (org_id = current_setting(''app.tenant_id'', true))',
			business_table
		);
	end loop;
end
$$;

-- The connector reads its own company's tier but can't change it: moving a
-- company between tiers is an operator's job (scripts/set-tier.mjs), done as the owner.
grant select on tenants to stockroom_connector;
grant select, insert, update on company_settings to stockroom_connector;
revoke truncate on tenants, company_settings from public, stockroom_connector, current_user;
