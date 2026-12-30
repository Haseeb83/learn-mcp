-- 0007: row-level security on every business table (book lessons 19.8 and 19.9).
--
-- The database itself now keeps companies apart, even if a query has a bug.
-- Each row is visible, and may be written, only when its org_id equals the
-- company set for the current transaction:
--
--   select set_config('app.tenant_id', <company from the verified token>, true)
--
-- which the Worker's forTenant() helper runs at the start of every transaction.
-- * ENABLE turns the policies on; FORCE applies them to the table's owner too.
-- * The policy is for every role (no TO clause), not only the connector, so no
--   role that lacks BYPASSRLS can see rows without setting a company.
-- * current_setting(..., true) returns null when no company is set, and
--   org_id = null is never true, so a query with no company sees nothing.
-- * WITH CHECK applies the same test to rows being inserted or updated, so a
--   company can't write a row that belongs to another.

do $$
declare
	business_table text;
begin
	foreach business_table in array array[
		'public.customers', 'public.categories', 'public.products',
		'public.orders', 'public.order_items', 'staging.flat_sales'
	]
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
