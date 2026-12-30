import { z } from "zod";

// A calendar date such as 2026-03-31, checked to be a real day.
export const IsoDate = z
	.string()
	.regex(/^\d{4}-\d{2}-\d{2}$/, "Use the form YYYY-MM-DD, for example 2026-03-31.")
	.refine((value) => !Number.isNaN(Date.parse(`${value}T00:00:00Z`)) && new Date(`${value}T00:00:00Z`).toISOString().startsWith(value), {
		message: "That isn't a real date.",
	});

// A customer's or product's exact name, as the other tools show it.
export const Name = z.string().trim().min(1).max(200);
