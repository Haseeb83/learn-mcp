import { describe, expect, it } from "vitest";
import { tenantEnvelope, tenantKey, tenantObjectName } from "../../src/tenant.ts";

const tenant = { orgId: "orgA1", userId: "user7", requestId: "req-42" };

describe("tenantKey", () => {
	it("starts every key with the company", () => {
		expect(tenantKey(tenant, "settings")).toBe("org:orgA1:settings");
		expect(tenantKey(tenant, "cache", "monthly_revenue")).toBe("org:orgA1:cache:monthly_revenue");
	});

	it("refuses a part with a colon, which could make one company's key look like another's", () => {
		expect(() => tenantKey(tenant, "x:org:orgB2")).toThrow();
		expect(() => tenantKey({ orgId: "orgA1:user:u" }, "settings")).toThrow();
		expect(() => tenantKey(tenant, "")).toThrow();
	});

	it("refuses a key with nothing after the company", () => {
		expect(() => tenantKey(tenant)).toThrow();
	});
});

describe("tenantObjectName", () => {
	it("names a person's object by company and user, and a company's by company alone", () => {
		expect(tenantObjectName(tenant)).toBe("org:orgA1:user:user7");
		expect(tenantObjectName(tenant, "company")).toBe("org:orgA1:company");
	});

	it("gives the same person different objects in different companies", () => {
		expect(tenantObjectName({ orgId: "orgB2", userId: "user7" })).not.toBe(tenantObjectName(tenant));
	});
});

describe("tenantEnvelope", () => {
	it("carries the company, the user and the request, and nothing else", () => {
		const envelope = tenantEnvelope({ ...tenant, role: "admin", tier: "shared", databaseBinding: "HYPERDRIVE" } as never);
		expect(envelope).toEqual({ orgId: "orgA1", userId: "user7", requestId: "req-42" });
	});
});
