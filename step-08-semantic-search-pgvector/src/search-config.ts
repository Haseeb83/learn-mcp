// The similarity below which search_sales_policy abstains: no passage is close
// enough to the question to be the answer, so it returns none, and the model
// says the policies don't cover it instead of citing the nearest wrong rule.
//
// A threshold is a measured trade-off, not a guess: too high and answerable
// questions get "not covered", too low and off-topic questions get a random
// rule. Each is tuned on evals/retrieval.json with npm run eval:retrieval
// (NOTES.md records the runs). Each embedder needs its own, because their
// similarities live on different scales.
export const ABSTAIN_BELOW = {
	"workers-ai": 0.5,
	test: 0.25,
} as const;

export type Embedder = keyof typeof ABSTAIN_BELOW;

export const TOP_PASSAGES = 3;
