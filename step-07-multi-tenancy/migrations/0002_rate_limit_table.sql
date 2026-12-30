-- Migration number: 0002 	 2026-12-30T15:07:53.858Z
-- Better Auth's rate-limit counters, shared by every copy of the Worker (rateLimit:
-- { storage: "database" } in src/auth/auth.ts). Generated with npm run auth:generate.

create table "rateLimit" ("id" text not null primary key, "key" text not null unique, "count" integer not null, "lastRequest" bigint not null);
