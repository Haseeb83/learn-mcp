import { type App, useApp, useHostStyles } from "@modelcontextprotocol/ext-apps/react";
import { useState } from "react";

// Connects a widget to the host (Claude, ChatGPT, or any MCP Apps host) with
// the standard @modelcontextprotocol/ext-apps API only, and hands back:
// * result: the structuredContent of the tool call the widget belongs to,
// * input: the arguments the model called it with,
// * app: for calling tools back through the host (app.callServerTool).
// The host's theme (colours, fonts, light or dark) is applied as CSS variables.
export function useToolResult<Result, Input = Record<string, unknown>>(name: string) {
	const [result, setResult] = useState<Result | null>(null);
	const [input, setInput] = useState<Input | null>(null);
	const [failed, setFailed] = useState<string | null>(null);
	const { app, isConnected, error } = useApp({
		appInfo: { name, version: "1.0.0" },
		capabilities: {},
		// The iframe's height follows the content.
		autoResize: true,
		// Handlers are set before the app connects, so the first result isn't missed.
		onAppCreated: (created: App) => {
			created.ontoolinput = (params) => setInput((params.arguments ?? {}) as Input);
			created.ontoolresult = (params) => {
				if (params.isError) {
					const text = params.content?.find((item) => item.type === "text");
					setFailed(text && "text" in text ? text.text : "The tool reported an error.");
					return;
				}
				setFailed(null);
				setResult((params.structuredContent ?? null) as Result | null);
			};
		},
	});
	useHostStyles(app, app?.getHostContext());
	return { app, result, setResult, input, isConnected, error: error?.message ?? failed };
}

// Calls one of this server's tools from inside the widget. The host sends it as
// the signed-in user, so the server checks the token, company and role exactly
// as for a call the model makes: a widget gets no extra rights.
export async function callTool<T>(app: App, name: string, args: Record<string, unknown>): Promise<{ data?: T; error?: string }> {
	const result = await app.callServerTool({ name, arguments: args });
	if (result.isError) {
		const text = result.content.find((item) => item.type === "text");
		return { error: text && "text" in text ? text.text : "The tool reported an error." };
	}
	return { data: result.structuredContent as T };
}

export const rupees = (value: number) => `Rs ${value.toLocaleString("en-PK", { maximumFractionDigits: 2 })}`;
