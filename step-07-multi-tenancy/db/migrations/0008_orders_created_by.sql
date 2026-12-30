-- 0008: remember who created an order.
--
-- create_order records the signed-in user's ID (from the verified token).
-- Orders imported from the spreadsheet have no creator, so the column is optional.

alter table orders add column created_by text;
