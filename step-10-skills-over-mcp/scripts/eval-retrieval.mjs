// Measures retrieval on the fixed question set (evals/retrieval.json):
// * found in the top three: answerable questions whose expected rule is among
//   the three passages returned (and the search didn't abstain);
// * abstentions: off-topic questions where the search correctly returned nothing.
//
//   npm run eval:retrieval                        bge-m3 on Workers AI (cf login)
//   npm run eval:retrieval -- --embedder test     the test embedder, no network
//   npm run eval:retrieval -- --sweep             the scores at a range of thresholds
//   npm run eval:retrieval -- --check             exit 1 if a score is below evals/baseline.json (CI)
//
// It ranks passages in memory with the same cosine similarity pgvector uses
// (1 - <=>), against each company's own policies only, and applies the same
// threshold and top three as search_sales_policy, so it measures what the tool
// would return. The database adds the company filter, which the tests check.

import { readdirSync, readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { splitPolicy } from "../src/policy-text.ts";
import { ABSTAIN_BELOW, TOP_PASSAGES } from "../src/search-config.ts";
import { cosineSimilarity } from "../src/test-embedder.ts";
import { embedTexts } from "./embedders.mjs";

const { values } = parseArgs({
	options: {
		embedder: { type: "string", default: "workers-ai" },
		threshold: { type: "string" },
		sweep: { type: "boolean" },
		check: { type: "boolean" },
	},
});
const embedder = values.embedder;
if (!(embedder in ABSTAIN_BELOW)) throw new Error(`Unknown embedder ${embedder}: use workers-ai or test.`);

const root = new URL("../", import.meta.url);
const { questions } = JSON.parse(readFileSync(new URL("evals/retrieval.json", root), "utf8"));

// Every company's passages, one per rule.
const passages = [];
for (const company of [...new Set(questions.map((q) => q.company))]) {
	const folder = new URL(`policies/${company}/`, root);
	for (const file of readdirSync(folder).filter((name) => name.endsWith(".md")).sort()) {
		const document = file.slice(0, -3);
		const { passages: rules } = splitPolicy(readFileSync(new URL(file, folder), "utf8"), document);
		for (const rule of rules) passages.push({ company, document, line: rule.line, content: rule.content });
	}
}

const vectors = embedTexts([...passages.map((p) => p.content), ...questions.map((q) => q.question)], embedder);
passages.forEach((p, i) => (p.vector = vectors[i]));
questions.forEach((q, i) => (q.vector = vectors[passages.length + i]));

// The top three of the company's own passages, best first.
for (const q of questions) {
	q.ranked = passages
		.filter((p) => p.company === q.company)
		.map((p) => ({ document: p.document, line: p.line, similarity: cosineSimilarity(q.vector, p.vector) }))
		.sort((a, b) => b.similarity - a.similarity)
		.slice(0, TOP_PASSAGES);
}

function score(threshold) {
	let found = 0;
	let answerable = 0;
	let abstained = 0;
	let offTopic = 0;
	const results = questions.map((q) => {
		const abstains = (q.ranked[0]?.similarity ?? 0) < threshold;
		const returned = abstains ? [] : q.ranked;
		if (q.expect === "abstain") {
			offTopic++;
			if (abstains) abstained++;
			return { q, ok: abstains, returned };
		}
		answerable++;
		const ok = returned.some((r) => r.document === q.expect.document && r.line === q.expect.line);
		if (ok) found++;
		return { q, ok, returned };
	});
	return { foundInTop3: found / answerable, abstentions: abstained / offTopic, found, answerable, abstained, offTopic, results };
}

const threshold = values.threshold ? Number(values.threshold) : ABSTAIN_BELOW[embedder];
const percent = (x) => `${Math.round(x * 100)}%`;

if (values.sweep) {
	console.log(`embedder ${embedder}: scores by threshold`);
	for (let t = 0.1; t <= 0.8001; t += 0.05) {
		const s = score(t);
		console.log(`  ${t.toFixed(2)}  found in top 3 ${s.found}/${s.answerable}  abstentions ${s.abstained}/${s.offTopic}`);
	}
	process.exit(0);
}

const s = score(threshold);
console.log(`embedder ${embedder}, threshold ${threshold}\n`);
for (const { q, ok, returned } of s.results) {
	const expected = q.expect === "abstain" ? "abstain" : `${q.expect.document}:${q.expect.line}`;
	const got = returned.length ? returned.map((r) => `${r.document}:${r.line} (${r.similarity.toFixed(3)})`).join(", ") : `abstained (best ${q.ranked[0]?.similarity.toFixed(3)})`;
	console.log(`${ok ? "ok  " : "MISS"} [${q.company}] ${q.question}\n     expected ${expected}; got ${got}`);
}
console.log(`\nfound in top 3: ${s.found}/${s.answerable} (${percent(s.foundInTop3)})   abstentions: ${s.abstained}/${s.offTopic} (${percent(s.abstentions)})`);

if (values.check) {
	const baseline = JSON.parse(readFileSync(new URL("evals/baseline.json", root), "utf8"))[embedder];
	const drops = [];
	if (s.foundInTop3 < baseline.foundInTop3) drops.push(`found in top 3 fell from ${percent(baseline.foundInTop3)} to ${percent(s.foundInTop3)}`);
	if (s.abstentions < baseline.abstentions) drops.push(`abstentions fell from ${percent(baseline.abstentions)} to ${percent(s.abstentions)}`);
	if (drops.length) {
		console.error(`\nRetrieval got worse: ${drops.join("; ")}.`);
		process.exit(1);
	}
	console.log("\nNo drop against evals/baseline.json.");
}
