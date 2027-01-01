-- 0014: bulk order imports (step 12).
--
-- bulk_import_orders records an import here and puts its rows on a queue in
-- batches; the queue consumer writes each row's outcome to import_rows. An
-- import is finished when every row has an outcome, so status is worked out
-- from the rows, never from counters a retried message could count twice.

create table imports (
	org_id text not null,
	import_id text not null check (import_id ~ '^imp_[0-9a-f]{24}$'),
	-- The user who started it: the consumer re-checks they may still import.
	started_by text not null,
	total_rows integer not null check (total_rows between 1 and 1000),
	-- running, or refused: the person who started it lost the right to import
	-- while it ran. Once refused, no more rows are written.
	status text not null default 'running' check (status in ('running', 'refused')),
	refused_reason text,
	created_at timestamptz not null default now(),
	primary key (org_id, import_id)
);

create table import_rows (
	org_id text not null,
	import_id text not null,
	-- The row's number in the CSV (1 is the first row after the header).
	row_number integer not null check (row_number >= 1),
	-- failed rows keep the reason, for the person to fix and import again.
	outcome text not null check (outcome in ('imported', 'failed')),
	order_ref text,
	reason text,
	recorded_at timestamptz not null default now(),
	-- One outcome per row: a retried message can't record a row twice, or
	-- create its order twice (the order and this row are saved together).
	primary key (org_id, import_id, row_number),
	foreign key (org_id, import_id) references imports (org_id, import_id) on delete cascade
);

do $$
declare
	business_table text;
begin
	foreach business_table in array array['public.imports', 'public.import_rows']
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

grant select, insert, update on imports, import_rows to stockroom_connector;
-- Only to take back an import whose rows the queue didn't accept (none written).
grant delete on imports to stockroom_connector;
revoke truncate on imports, import_rows from public, stockroom_connector, current_user;
