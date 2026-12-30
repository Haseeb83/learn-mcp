import { env } from "cloudflare:workers";
import { EMBEDDING_DIMENSIONS, testEmbedding } from "./test-embedder.ts";

// Turns texts into embeddings. Normally bge-m3 on Workers AI, through the
// Worker's AI binding. In the tests (EMBEDDER=test) the deterministic test
// embedder instead, so tests need no network.
//
// The question and the passages must come from the same model: each model
// places meanings in its own space, so a bge-m3 vector compared with another
// model's vector gives a number with no meaning at all. That is why the
// passages are embedded with bge-m3 too, and why changing model means
// embedding every passage again.

export const EMBEDDING_MODEL = "@cf/baai/bge-m3";

export async function embed(texts: string[]): Promise<number[][]> {
	if (texts.length === 0) return [];
	const vectors =
		env.EMBEDDER === "test"
			? texts.map(testEmbedding)
			: ((await env.AI.run(EMBEDDING_MODEL, { text: texts })) as { data?: number[][] }).data;
	// Fail loudly: a wrong-sized or partial vector would be stored or compared
	// silently, and every search after it would be quietly wrong.
	if (!vectors || vectors.length !== texts.length) {
		throw new Error(`Expected ${texts.length} embeddings from ${EMBEDDING_MODEL}, got ${vectors?.length ?? "none"}.`);
	}
	for (const vector of vectors) {
		if (vector.length !== EMBEDDING_DIMENSIONS || !vector.every(Number.isFinite)) {
			throw new Error(`Expected ${EMBEDDING_DIMENSIONS} numbers per embedding from ${EMBEDDING_MODEL}, got ${vector.length}.`);
		}
	}
	return vectors;
}

// pgvector reads a vector written as text: [0.1,0.2,...]. Passed as a query
// parameter and cast with ::vector, never pasted into SQL.
export function toVector(vector: number[]): string {
	return `[${vector.join(",")}]`;
}
