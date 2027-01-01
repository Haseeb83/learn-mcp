import type { TenantContext } from "./tenant.ts";
import { toolError } from "./tools/tool-result.ts";
import { RATE_LIMIT, userState } from "./user-state.ts";

// Called first in every tool that changes something. The count lives in the
// user's own UserState object, so it is exact: every copy of the Worker, in
// every location, counts into the same place. Returns a recoverable error to
// give the model (with when to try again), or null to go ahead.
export async function checkRateLimit(tenant: TenantContext) {
	const result = await userState(tenant).takeRateLimit();
	if (result.allowed) return null;
	return toolError(
		`Too many changes: each person can make at most ${RATE_LIMIT.calls} changes a minute, and that limit is reached. Nothing was changed. Wait ${result.retryAfterSeconds} second(s), then try again.`,
	);
}
