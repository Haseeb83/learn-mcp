// The fixed SQL behind search_sales_policy, find_products and
// add_policy_document. As everywhere, each query names the company itself
// ($1 = org_id) as well as running under row-level security; the query check
// (test/query-check.test.ts) proves the filter is there.
//
// <=> is pgvector's cosine distance: 0 for the same direction, up to 2 for
// opposite. Similarity is 1 - distance. Ordering by distance is nearest first.
// Vectors arrive as text parameters ("[0.1,0.2,...]") cast with ::vector.

// $1 company, $2 question vector, $3 how many.
export const SEARCH_PASSAGES_SQL = `
	select document_id as document, line, content,
		round((1 - (embedding <=> $2::vector))::numeric, 4)::float8 as similarity
	from policy_passages
	where org_id = $1
	order by embedding <=> $2::vector
	limit $3`;

// $1 company, $2 description vector, $3 how many.
export const FIND_PRODUCTS_BY_MEANING_SQL = `
	select p.name as product, c.name as category, p.description, p.list_price::float8 as list_price,
		round((1 - (p.description_embedding <=> $2::vector))::numeric, 4)::float8 as similarity
	from products p
	join categories c on c.org_id = p.org_id and c.category_id = p.category_id
	where p.org_id = $1 and p.description_embedding is not null
	order by p.description_embedding <=> $2::vector
	limit $3`;

// How many of the company's products have embeddings yet. $1 company.
export const INDEXED_PRODUCTS_SQL = `
	select count(*) filter (where description_embedding is not null)::int as indexed, count(*)::int as products
	from products where org_id = $1`;

// add_policy_document, in one transaction. $1 company, $2 document.
export const DOCUMENT_VERSION_SQL = "select version from policy_documents where org_id = $1 and document_id = $2";
// Removing the document removes its passages too (on delete cascade).
export const DELETE_DOCUMENT_SQL = "delete from policy_documents where org_id = $1 and document_id = $2";
// $1 company, $2 document, $3 title, $4 version, $5 the admin.
export const INSERT_DOCUMENT_SQL = `
	insert into policy_documents (org_id, document_id, title, version, updated_by) values ($1, $2, $3, $4, $5)`;
// $1 company, $2 document, $3 lines, $4 contents, $5 embeddings as text (same order).
export const INSERT_PASSAGES_SQL = `
	insert into policy_passages (org_id, document_id, line, content, embedding)
	select $1, $2, passage.line, passage.content, passage.embedding::vector
	from unnest($3::int[], $4::text[], $5::text[]) as passage (line, content, embedding)`;
