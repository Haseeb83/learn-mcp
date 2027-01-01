// Embedding for the Node scripts (npm run embed, npm run eval:retrieval).
//
// "workers-ai" runs bge-m3 on Workers AI with `cf ai run`, which uses your
// Cloudflare login, so no separate API token has to be created or stored.
// "test" is the deterministic test embedder the Worker's tests use.

import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { EMBEDDING_DIMENSIONS, testEmbedding } from "../src/test-embedder.ts";

const MODEL = "@cf/baai/bge-m3";
const BATCH = 50;

function embedWithWorkersAi(texts) {
	const cf = fileURLToPath(new URL("../node_modules/cf/bin/cf", import.meta.url));
	const vectors = [];
	for (let i = 0; i < texts.length; i += BATCH) {
		const batch = texts.slice(i, i + BATCH);
		// No shell, so the JSON body reaches cf as one argument on Windows too.
		const output = execFileSync(process.execPath, [cf, "ai", "run", MODEL, "--body", JSON.stringify({ text: batch })], {
			encoding: "utf8",
			maxBuffer: 64 * 1024 * 1024,
		});
		const json = JSON.parse(output.slice(output.indexOf("{")));
		const data = json.data ?? json.result?.data;
		if (!Array.isArray(data) || data.length !== batch.length) throw new Error(`Expected ${batch.length} embeddings from ${MODEL}.`);
		vectors.push(...data);
	}
	return vectors;
}

export function embedTexts(texts, embedder) {
	const vectors = embedder === "test" ? texts.map(testEmbedding) : embedWithWorkersAi(texts);
	for (const vector of vectors) {
		if (vector.length !== EMBEDDING_DIMENSIONS) throw new Error(`Expected ${EMBEDDING_DIMENSIONS} numbers per embedding, got ${vector.length}.`);
	}
	return vectors;
}
