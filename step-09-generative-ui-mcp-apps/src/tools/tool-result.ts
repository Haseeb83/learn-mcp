// A recoverable error the model can read and act on, instead of a thrown one.
export function toolError(text: string) {
	return { isError: true, content: [{ type: "text" as const, text }] };
}
