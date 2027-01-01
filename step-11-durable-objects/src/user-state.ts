import { DurableObject, exports } from "cloudflare:workers";
import { type TenantContext, tenantObjectName } from "./tenant.ts";

// Per-user state that must be exactly right and doesn't belong in the business
// database: a draft order built over several tool calls, and a rate-limit
// count. One UserState object per signed-in user in one company.
//
// * Naming: every request for the same name reaches the same object, anywhere
//   in the world. The name is built by tenantObjectName from the verified
//   company and user IDs (org:<orgId>:user:<userId>), never from tool input, so
//   a user can only ever reach their own object, and the same person in two
//   companies has two separate objects.
// * Storage: each object has its own storage (SQLite-backed). It survives
//   between requests, restarts and deploys.
// * Consistency: an object handles one request at a time (with input gates
//   while it awaits storage), so two simultaneous calls can't both take the
//   last rate-limit slot, and a read always sees the last write. KV, which is
//   eventually consistent, couldn't promise either.
// * Idle: with no requests, the object is evicted from memory; its storage
//   stays. An alarm wakes it up at a set time even with no requests.
//
// The /mcp handler itself stays stateless (createMcpHandler builds a server per
// request). That's the difference from the old McpAgent pattern, where each MCP
// *session* was a Durable Object holding the whole conversation's state: here
// state lives per *user*, only for what needs it, and the protocol layer keeps nothing.

export type DraftLine = { product: string; quantity: number };
export type Draft = { customer: string | null; lines: DraftLine[]; updatedAt: string };
export type RateLimitResult = { allowed: boolean; remaining: number; retryAfterSeconds: number };

export const MAX_DRAFT_LINES = 20;
export const DRAFT_TTL_MS = 24 * 60 * 60 * 1000;
export const RATE_LIMIT = { calls: 20, windowMs: 60_000 };

export class UserState extends DurableObject<Env> {
	async getDraft(): Promise<Draft | null> {
		return (await this.ctx.storage.get<Draft>("draft")) ?? null;
	}

	// Adds lines to the draft (adding quantities for a product already on it)
	// and sets or changes its customer. Names must already be the exact,
	// checked names: the tool validates them first.
	async addToDraft(customer: string | null, lines: DraftLine[]): Promise<Draft> {
		const draft = (await this.getDraft()) ?? { customer: null, lines: [], updatedAt: "" };
		const merged = [...draft.lines];
		for (const line of lines) {
			const existing = merged.find((l) => l.product === line.product);
			if (existing) existing.quantity = Math.min(1000, existing.quantity + line.quantity);
			else merged.push({ ...line });
		}
		if (merged.length > MAX_DRAFT_LINES) {
			throw new RangeError(`A draft can hold at most ${MAX_DRAFT_LINES} products.`);
		}
		const updated: Draft = { customer: customer ?? draft.customer, lines: merged, updatedAt: new Date().toISOString() };
		await this.ctx.storage.put("draft", updated);
		// Clear it if nobody touches it for a day. Each change moves the alarm.
		await this.ctx.storage.setAlarm(Date.now() + DRAFT_TTL_MS);
		return updated;
	}

	async clearDraft(): Promise<void> {
		await this.ctx.storage.delete("draft");
		await this.ctx.storage.deleteAlarm();
	}

	// An exact sliding window: the times of this user's write calls in the last
	// minute. A call is allowed while fewer than RATE_LIMIT.calls happened in
	// the window; otherwise it says how many seconds until the oldest drops out.
	async takeRateLimit(now = Date.now()): Promise<RateLimitResult> {
		const since = now - RATE_LIMIT.windowMs;
		const calls = ((await this.ctx.storage.get<number[]>("writes")) ?? []).filter((time) => time > since);
		if (calls.length >= RATE_LIMIT.calls) {
			const retryAfterSeconds = Math.max(1, Math.ceil((calls[0]! + RATE_LIMIT.windowMs - now) / 1000));
			await this.ctx.storage.put("writes", calls);
			return { allowed: false, remaining: 0, retryAfterSeconds };
		}
		calls.push(now);
		await this.ctx.storage.put("writes", calls);
		return { allowed: true, remaining: RATE_LIMIT.calls - calls.length, retryAfterSeconds: 0 };
	}

	// Runs when the alarm fires, even if no request arrives. The draft goes only
	// if it really wasn't touched for a day (an alarm can be late, not early).
	override async alarm(): Promise<void> {
		const draft = await this.getDraft();
		if (!draft) return;
		const age = Date.now() - Date.parse(draft.updatedAt);
		if (age >= DRAFT_TTL_MS) await this.ctx.storage.delete("draft");
		else await this.ctx.storage.setAlarm(Date.parse(draft.updatedAt) + DRAFT_TTL_MS);
	}
}

// The signed-in user's own object, named from the verified tenant context.
export function userState(tenant: Pick<TenantContext, "orgId" | "userId">) {
	return exports.UserState.getByName(tenantObjectName(tenant));
}
