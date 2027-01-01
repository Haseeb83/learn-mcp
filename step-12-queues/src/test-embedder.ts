// A deterministic stand-in for bge-m3, for unit tests and CI: no network, no
// Cloudflare login, and the same text always gives the same 1,024 numbers.
//
// It is a bag of words: each word (lowercased, a trailing "s" dropped, common
// words skipped) is hashed to one of the 1,024 positions, and the list is
// scaled to length 1. Texts that share words point in similar directions, so
// search ranks and abstains in a way tests can check, but it knows nothing of
// meaning ("refund" and "money back" share no words). The real model does.
//
// Also imported by the Node scripts (npm run embed, npm run eval:retrieval),
// so it uses only plain TypeScript Node can run directly.

export const EMBEDDING_DIMENSIONS = 1024;

const STOP_WORDS = new Set(
	"a an and are as at be by can do does for from get give has have how i if in is it its may me my no not of on or our so that the their them then there they this to up us was we what when which who will with without would you your".split(
		" ",
	),
);

function hash(word: string): number {
	// FNV-1a, 32-bit.
	let h = 0x811c9dc5;
	for (let i = 0; i < word.length; i++) {
		h ^= word.charCodeAt(i);
		h = Math.imul(h, 0x01000193);
	}
	return h >>> 0;
}

export function testEmbedding(text: string): number[] {
	const vector = new Array<number>(EMBEDDING_DIMENSIONS).fill(0);
	const words = text
		.toLowerCase()
		.replace(/[^a-z0-9%]+/g, " ")
		.split(" ")
		.filter((word) => word && !STOP_WORDS.has(word))
		.map((word) => (word.length > 3 && word.endsWith("s") ? word.slice(0, -1) : word));
	for (const word of words) vector[hash(word) % EMBEDDING_DIMENSIONS]! += 1;
	const length = Math.sqrt(vector.reduce((sum, value) => sum + value * value, 0));
	// A text with no words still needs a direction: a fixed one nothing else shares much.
	return length === 0 ? vector.map((_, i) => (i === 0 ? 1 : 0)) : vector.map((value) => value / length);
}

// Cosine similarity, as pgvector computes it: 1 - (a <=> b).
export function cosineSimilarity(a: number[], b: number[]): number {
	let dot = 0;
	let lengthA = 0;
	let lengthB = 0;
	for (let i = 0; i < a.length; i++) {
		dot += a[i]! * b[i]!;
		lengthA += a[i]! * a[i]!;
		lengthB += b[i]! * b[i]!;
	}
	return dot / Math.sqrt(lengthA * lengthB);
}
