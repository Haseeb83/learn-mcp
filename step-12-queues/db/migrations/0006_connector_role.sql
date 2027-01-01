-- 0006: the role the Worker connects as.
--
-- Two roles from here on. The owner (neondb_owner) runs migrations and scripts.
-- The connector (stockroom_connector) is all the Worker gets: it can read and
-- write business rows, but not change the schema, not run TRUNCATE, and it
-- doesn't bypass row-level security.
--
-- It is created here in SQL, not in the Neon console: a role made in the
-- console or API joins neon_superuser and gets BYPASSRLS, which skips every
-- policy. (On Neon, neondb_owner itself has BYPASSRLS, which is why the Worker
-- must never connect as the owner.)
--
-- The role has no password here: a password never goes in a migration. It is
-- set per branch by the deploy script, and the test setup sets a throwaway one.

do $$
begin
	if not exists (select 1 from pg_roles where rolname = 'stockroom_connector') then
		create role stockroom_connector with login nocreatedb nocreaterole noinherit nobypassrls;
	end if;
end
$$;

-- Whatever the role was given before, it has only this now. (A new role is
-- never a superuser and can't replicate; Neon's owner isn't a true superuser,
-- so it may not name those two attributes, even to turn them off.)
alter role stockroom_connector with login nocreatedb nocreaterole noinherit nobypassrls;

-- Business rows: read and write, nothing more. It can't create objects anywhere.
revoke create on schema public from public;
grant usage on schema public to stockroom_connector;
grant select, insert, update, delete on customers, categories, products, orders, order_items to stockroom_connector;

-- compare_designs reads the original flat sheet. The other staging tables are
-- the normalization steps and stay owner-only.
grant usage on schema staging to stockroom_connector;
grant select on staging.flat_sales to stockroom_connector;

-- Row-level security doesn't apply to TRUNCATE, which empties a table for every
-- company at once. Nobody gets it, the owner included.
revoke truncate on customers, categories, products, orders, order_items, staging.flat_sales from public, stockroom_connector, current_user;

-- Functions can be run by everyone unless revoked. Copying demo data is a job
-- for the owner's seed script, not for the Worker.
revoke execute on function copy_demo_data(text) from public;
