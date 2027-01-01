import { type Skill, type SkillReadResult, type SkillSource, skillEntry } from "@modelcontextprotocol/server/ext/skills";
import { companyName, loadPlaybook, renderPlaybookSkill } from "../playbook.ts";
import type { TenantContext } from "../tenant.ts";
import monthlySalesReview from "./monthly-sales-review/SKILL.md?raw";
import summaryTemplate from "./monthly-sales-review/summary-template.md?raw";

// The skills this server offers, as a SkillSource for the SDK's Skills over
// MCP extension (@modelcontextprotocol/server/ext/skills). The extension
// answers skills/list and skills/get, serves each skill's files through
// resources/read at skill://<skill>/<file>, works out each file's digest, and
// declares the capability. What we decide is which skills this caller sees,
// and the cache scope (private, set where the extension is attached).
//
// * monthly-sales-review: the same for everyone. It holds no company's data;
//   it only says which company-scoped tools to call and how to write the review.
// * company-playbook: built for the caller's company alone, from its settings
//   in Neon, through the tenant context (never a company ID from input). A
//   company with no playbook gets no company-playbook skill.
//
// The server is built per request for one caller, so this source only ever
// knows that caller's company.

type Catalog = { skills: Skill[]; files: Map<string, string> };

export function createSkillSource(tenant: TenantContext): SkillSource {
	let catalog: Promise<Catalog> | undefined;
	// Built once per request, on first use: list, get and read all see the same version.
	const load = () => (catalog ??= buildCatalog(tenant));

	return {
		async list() {
			return { skills: (await load()).skills };
		},
		async get(uri) {
			return (await load()).skills.find((skill) => skill.uri === uri);
		},
		async read(uri): Promise<SkillReadResult | undefined> {
			const text = (await load()).files.get(uri);
			return text === undefined ? undefined : { text, mimeType: "text/markdown" };
		},
	};
}

async function buildCatalog(tenant: TenantContext): Promise<Catalog> {
	const files = new Map<string, string>();
	const add = async (path: string, contents: Record<string, string>) => {
		// skillEntry checks the frontmatter and works out each file's digest. A
		// digest is the content's fingerprint, so when a playbook changes, its
		// digest changes, and the client sees new content to approve again
		// (the extension has no version field of its own).
		const skill = await skillEntry(path, contents);
		for (const [file, text] of Object.entries(contents)) files.set(`skill://${path}/${file}`, text);
		return skill;
	};

	const skills = [await add("monthly-sales-review", { "SKILL.md": monthlySalesReview, "summary-template.md": summaryTemplate })];
	const playbook = await loadPlaybook(tenant);
	if (playbook) {
		skills.push(await add("company-playbook", { "SKILL.md": renderPlaybookSkill(await companyName(tenant), playbook) }));
	}
	return { skills, files };
}
