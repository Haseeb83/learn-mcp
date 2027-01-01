// This step's own queues (created with `cf queues create`). Kept in a file with
// no imports, so cloudflare.config.ts can read the same names the Worker uses.
// A queue has one consumer, so every step needs its own names: a shared name
// would let this step take another step's messages.
export const IMPORT_QUEUE = "learn-mcp-step-12-order-imports";
// Where a batch of rows lands after failing every retry.
export const IMPORT_DEAD_LETTER_QUEUE = "learn-mcp-step-12-order-imports-dlq";
