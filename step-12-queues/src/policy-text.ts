// Splits a policy document into passages, one per numbered rule:
//
//   # Discounts
//   1. A sales rep may give a discount of up to 10% ...
//   2. Discounts above 10% ...
//
// Each rule becomes one passage whose line is the rule's number, so a search
// finds one rule and cites it as "discounts, line 2". One passage per rule
// keeps the match, the citation and the answer about the same thing.
// Used by add_policy_document and by npm run embed, so both split the same way.

export type Passage = { line: number; content: string };
export type PolicyDocument = { title: string; passages: Passage[] };

export const MAX_RULES = 40;
export const MAX_RULE_LENGTH = 1000;

export function splitPolicy(text: string, fallbackTitle: string): PolicyDocument {
	const lines = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
	const heading = lines.find((line) => line.startsWith("# "));
	const passages: Passage[] = [];
	for (const line of lines) {
		const rule = line.match(/^(\d+)[.)]\s+(.+)$/);
		if (!rule) continue;
		const number = Number(rule[1]);
		if (passages.some((passage) => passage.line === number)) {
			throw new Error(`Rule ${number} appears twice. Number each rule once.`);
		}
		passages.push({ line: number, content: rule[2]!.trim() });
	}
	if (passages.length === 0) throw new Error('No numbered rules found. Write one rule per line, as "1. ...", "2. ...".');
	if (passages.length > MAX_RULES) throw new Error(`Too many rules: ${passages.length}; the limit is ${MAX_RULES}. Split it into several documents.`);
	const long = passages.find((passage) => passage.content.length > MAX_RULE_LENGTH);
	if (long) throw new Error(`Rule ${long.line} is longer than ${MAX_RULE_LENGTH} characters. Split it into shorter rules.`);
	return { title: heading ? heading.slice(2).trim() : fallbackTitle, passages };
}
