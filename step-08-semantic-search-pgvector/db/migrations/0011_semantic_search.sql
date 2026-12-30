-- 0011: search by meaning with pgvector (book lessons 19.13 to 19.16).
--
-- An embedding is a list of 1,024 numbers that bge-m3 (on Workers AI) gives a
-- piece of text: texts that mean similar things get lists that point in similar
-- directions. The cosine distance between two lists (<=>) is 0 for the same
-- direction and grows as meanings drift apart; similarity is 1 - distance.
--
-- Policies are stored one rule per passage, so a search finds, and cites, one
-- rule: document and line. Product descriptions get an embedding too, for
-- find_products. Like every business table, both are owned by a company: the
-- company is in every key, and row-level security is forced.

create extension if not exists vector;

create table policy_documents (
	org_id text not null,
	-- A short name such as "discounts", used in citations.
	document_id text not null check (document_id ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and length(document_id) <= 60),
	title text not null check (length(trim(title)) > 0),
	-- Goes up by one each time the document is replaced.
	version integer not null default 1 check (version > 0),
	updated_at timestamptz not null default now(),
	updated_by text,
	primary key (org_id, document_id)
);

create table policy_passages (
	org_id text not null,
	document_id text not null,
	-- The rule's number in its document: what a citation points to.
	line integer not null check (line > 0),
	content text not null check (length(trim(content)) between 1 and 2000),
	-- bge-m3 always gives 1,024 numbers; a different model would need a new column.
	embedding vector(1024) not null,
	primary key (org_id, document_id, line),
	foreign key (org_id, document_id) references policy_documents (org_id, document_id) on delete cascade
);

-- One plain sentence per product, for searching by meaning ("something to cook
-- with" finds Cooking Oil). npm run embed fills in the embeddings.
alter table products add column description text;
alter table products add column description_embedding vector(1024);

update products set description = case name
	when 'Basmati Rice 5kg' then 'Long-grain aromatic rice in a 5 kg bag, for biryani and everyday cooking.'
	when 'Atta 10kg' then 'Whole wheat flour in a 10 kg sack, for making roti and chapati.'
	when 'Cooking Oil 5L' then 'Refined vegetable cooking oil in a 5 litre can, for frying and cooking.'
	when 'Ghee 1kg' then 'Clarified butter fat in a 1 kg tin, for rich curries and sweets.'
	when 'Sugar 5kg' then 'White refined sugar in a 5 kg bag, for tea, baking and desserts.'
	when 'Tea 950g' then 'Black tea leaves in a 950 g pack, for strong milky chai.'
	when 'Red Chilli 200g' then 'Ground red chilli powder in a 200 g pouch, a hot spice for curries.'
	when 'Daal Chana 1kg' then 'Split chickpea lentils in a 1 kg bag, for daal and snacks.'
	when 'Mineral Water 6x1.5L' then 'A pack of six 1.5 litre bottles of drinking water.'
	when 'Salt 800g' then 'Iodized table salt in an 800 g packet, for seasoning food.'
end;

-- Exact nearest-neighbour search reads every passage of the company. At a few
-- dozen rows per company that is fastest, and the planner will choose it. The
-- HNSW index makes approximate search fast once a table holds many thousands
-- of passages (NOTES.md shows EXPLAIN at both sizes).
create index policy_passages_embedding_idx on policy_passages using hnsw (embedding vector_cosine_ops);
create index products_description_embedding_idx on products using hnsw (description_embedding vector_cosine_ops);

do $$
declare
	business_table text;
begin
	foreach business_table in array array['public.policy_documents', 'public.policy_passages']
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

grant select, insert, update, delete on policy_documents, policy_passages to stockroom_connector;
revoke truncate on policy_documents, policy_passages from public, stockroom_connector, current_user;
