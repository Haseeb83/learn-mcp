-- 0013: each company's playbook settings, for its company-playbook skill.
--
-- A company admin sets these with update_company_playbook. The server renders
-- them into a skill for that company only, as quoted data, never as
-- instructions. Stored as plain values with tight limits, here as well as in
-- the tool, so nothing long or structured can be smuggled in.

create table company_playbooks (
	org_id text primary key,
	-- The revenue the company aims for each month, in rupees. Optional.
	monthly_revenue_target numeric(14, 2) check (monthly_revenue_target >= 0),
	-- Up to 10 of { "product": "...", "term": "..." }.
	product_terms jsonb not null default '[]' check (jsonb_typeof(product_terms) = 'array' and jsonb_array_length(product_terms) <= 10),
	-- Up to 8 steps, as strings, in order.
	sign_off_steps jsonb not null default '[]' check (jsonb_typeof(sign_off_steps) = 'array' and jsonb_array_length(sign_off_steps) <= 8),
	updated_at timestamptz not null default now(),
	updated_by text
);

alter table company_playbooks enable row level security;
alter table company_playbooks force row level security;
create policy tenant_isolation on company_playbooks for all
	using (org_id = current_setting('app.tenant_id', true))
	with check (org_id = current_setting('app.tenant_id', true));

grant select, insert, update on company_playbooks to stockroom_connector;
revoke truncate on company_playbooks from public, stockroom_connector, current_user;
