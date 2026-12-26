import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

const GetTimeInput = z.object({
	timezone: z
		.string()
		.trim()
		.min(1)
		.max(64)
		.optional()
		.describe('An IANA time zone name, for example "Asia/Karachi" or "Europe/London". Leave it out for UTC.'),
});

const GetTimeOutput = z.object({
	timezone: z.string().describe("The time zone the time is shown in."),
	iso: z.string().describe("The current instant in UTC, in ISO 8601 format."),
	formatted: z.string().describe("The local date and time in that time zone, for reading aloud."),
});

export function registerGetTime(server: McpServer): void {
	server.registerTool(
		"get_time",
		{
			title: "Get the current time",
			description:
				"Get the current date and time, in UTC or in a given time zone. Use this when the user asks what time or date it is, anywhere in the world. Pass a city's IANA time zone, such as Asia/Karachi for Lahore or Karachi.",
			inputSchema: GetTimeInput,
			outputSchema: GetTimeOutput,
			// Not idempotent: the answer changes every time it is called.
			annotations: { readOnlyHint: true, idempotentHint: false, openWorldHint: false },
		},
		async ({ timezone = "UTC" }) => {
			const now = new Date();
			let formatted: string;
			try {
				formatted = new Intl.DateTimeFormat("en-GB", {
					timeZone: timezone,
					dateStyle: "full",
					timeStyle: "long",
				}).format(now);
			} catch {
				// Intl throws a RangeError for a zone it doesn't know. Return an error
				// the model can recover from, instead of an opaque failure.
				return {
					isError: true,
					content: [
						{
							type: "text",
							text: `Unknown time zone "${timezone}". Use an IANA name such as "Asia/Karachi", "America/New_York" or "UTC".`,
						},
					],
				};
			}
			const output = { timezone, iso: now.toISOString(), formatted };
			return {
				content: [{ type: "text", text: `It is ${formatted} (${timezone}).` }],
				structuredContent: output,
			};
		},
	);
}
