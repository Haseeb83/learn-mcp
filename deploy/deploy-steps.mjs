// Deploys steps 04 to 12, doing the parts that need passwords or secrets,
// so I run it myself, in my own terminal, from the repo root:
//
//   node deploy/deploy-steps.mjs             every step, 04 to 12
//   node deploy/deploy-steps.mjs 07 08       only these steps
//
// For each step it:
// * steps 06 to 12, once: gives stockroom_connector a new random password on
//   the step's Neon branch (steps 10 to 12 keep the one npm run dev already
//   uses, because from step 10 dev shares the step's branch), creates the step's Hyperdrive config(s) with query
//   caching off (the request, with the password, is built in memory and never
//   written to a file), and writes their IDs into the step's cloudflare.config.ts;
// * deploys the Worker. A Worker that doesn't exist yet gets a new random
//   BETTER_AUTH_SECRET (and step 05 its DATABASE_URL) uploaded with it; one that
//   exists keeps its secrets. No secret or password is printed.
//
// Needs: the cf login (npx cf auth login) and the Neon login (npx neonctl auth)
// on this machine, and npm install done in each step. Afterwards, commit the
// Hyperdrive IDs it wrote into the cloudflare.config.ts files.

import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const NEON_PROJECT = "damp-night-28520315";
const NEONCTL = "neonctl@9.26.0";
const PLACEHOLDERS = { HYPERDRIVE: "00000000000000000000000000000000", HYPERDRIVE_ENTERPRISE: "00000000000000000000000000000001" };

const SHARED = { binding: "HYPERDRIVE", database: "neondb", suffix: "" };
const ENTERPRISE = { binding: "HYPERDRIVE_ENTERPRISE", database: "stockroom_enterprise", suffix: "-enterprise" };
const STEPS = {
	"04": { dir: "step-04-auth" },
	"05": { dir: "step-05-relational-databases", branch: "step-05", databaseUrlSecret: true },
	"06": { dir: "step-06-neon-production", branch: "step-06", hyperdrive: [SHARED] },
	"07": { dir: "step-07-multi-tenancy", branch: "step-07", hyperdrive: [SHARED, ENTERPRISE] },
	"08": { dir: "step-08-semantic-search-pgvector", branch: "step-08", hyperdrive: [SHARED, ENTERPRISE] },
	"09": { dir: "step-09-generative-ui-mcp-apps", branch: "step-09", hyperdrive: [SHARED, ENTERPRISE] },
	"10": { dir: "step-10-skills-over-mcp", branch: "step-10", hyperdrive: [SHARED, ENTERPRISE], sharesDevBranch: true },
	// The UserState Durable Object namespace is created by the first deploy.
	"11": { dir: "step-11-durable-objects", branch: "step-11", hyperdrive: [SHARED, ENTERPRISE], sharesDevBranch: true },
	// Its two queues already exist (created with cf queues create).
	"12": { dir: "step-12-queues", branch: "step-12", hyperdrive: [SHARED, ENTERPRISE], sharesDevBranch: true },
};

const pg = createRequire(join(ROOT, "step-10-skills-over-mcp", "package.json"))("pg");

// cf, run from a step folder (so it finds that step's cloudflare.config.ts),
// with no shell in between, so arguments reach it unchanged.
function cf(dir, args, env = process.env) {
	return execFileSync(process.execPath, [join(ROOT, dir, "node_modules", "cf", "bin", "cf"), ...args], { cwd: join(ROOT, dir), encoding: "utf8", env, stdio: ["ignore", "pipe", "pipe"] });
}

// The same, for a command whose arguments hold a password: on failure it
// throws only cf's own message, because Node's error repeats the whole
// command line, password included.
function cfQuiet(dir, args) {
	try {
		return cf(dir, args);
	} catch (error) {
		const message = String(error.stderr ?? "").trim() || `cf ${args.slice(0, 2).join(" ")} failed`;
		throw new Error(`cf ${args.slice(0, 2).join(" ")} failed:\n${message}`, { cause: null });
	}
}

function neonConnectionString(branch, database, { pooled }) {
	const args = ["--yes", NEONCTL, "connection-string", branch, "--project-id", NEON_PROJECT, "--database-name", database, "--role-name", "neondb_owner"];
	const url = execFileSync("npx", pooled ? [...args, "--pooled"] : args, { encoding: "utf8", shell: true, stdio: ["ignore", "pipe", "ignore"] }).trim();
	if (!url.startsWith("postgres")) throw new Error(`No connection string for ${database} on the ${branch} branch.`);
	return url;
}

function workerExists(step) {
	try {
		cf(step.dir, ["workers", "secrets", "list"]);
		return true;
	} catch {
		return false;
	}
}

async function setConnectorPassword(ownerUrl) {
	const password = randomBytes(32).toString("base64url");
	const client = new pg.Client({ connectionString: ownerUrl });
	client.on("error", () => {});
	await client.connect();
	try {
		// base64url only, so it is safe to put in the statement (ALTER ROLE takes no parameters).
		await client.query(`alter role stockroom_connector with password '${password}'`);
	} finally {
		await client.end();
	}
	return password;
}

// The connector's current password on a branch npm run dev also uses, from
// the step's git-ignored .dev.vars, so deploying doesn't lock dev out.
function devConnectorPassword(step) {
	const path = join(ROOT, step.dir, ".dev.vars");
	if (!existsSync(path)) return null;
	const line = readFileSync(path, "utf8").split(/\r?\n/).find((l) => l.startsWith("DEV_CONNECTOR_URL="));
	return line ? decodeURIComponent(new URL(line.slice("DEV_CONNECTOR_URL=".length)).password) : null;
}

async function createHyperdriveConfigs(name, step) {
	const configPath = join(ROOT, step.dir, "cloudflare.config.ts");
	let config = readFileSync(configPath, "utf8");
	const idOf = (h) => config.match(new RegExp(`${h.binding}: bindings\\.hyperdrive\\(\\{\\s*id: "([0-9a-f]{32})"`))?.[1];
	const needed = step.hyperdrive.filter((h) => idOf(h) === PLACEHOLDERS[h.binding]);
	if (needed.length === 0) return console.log("   Hyperdrive configs already set");
	// One password for the branch: the role is shared by every database on it.
	const password =
		(step.sharesDevBranch && devConnectorPassword(step)) || (await setConnectorPassword(neonConnectionString(step.branch, "neondb", { pooled: true })));
	// Hyperdrive does its own pooling, so it connects to Neon's direct (non-pooled) host.
	const bodyFor = (h) => ({
		name: `learn-mcp-step-${name}${h.suffix}`,
		origin: {
			scheme: "postgres",
			host: new URL(neonConnectionString(step.branch, h.database, { pooled: false })).hostname,
			port: 5432,
			database: h.database,
			user: "stockroom_connector",
			password,
		},
		// Off: a cache that doesn't see app.tenant_id could hand one company's rows to another.
		caching: { disabled: true },
	});
	// A config made by an earlier, interrupted run still has the old password,
	// which the line above just replaced, so give it the new one.
	for (const h of step.hyperdrive.filter((h) => !needed.includes(h))) {
		cfQuiet(step.dir, ["hyperdrive", "edit", idOf(h), "--body", JSON.stringify(bodyFor(h))]);
		console.log(`   updated Hyperdrive learn-mcp-step-${name}${h.suffix} with the new password`);
	}
	for (const h of needed) {
		const body = bodyFor(h);
		const output = cfQuiet(step.dir, ["hyperdrive", "create", "--body", JSON.stringify(body)]);
		const created = JSON.parse(output.slice(output.indexOf("{")));
		const id = created.id ?? created.result?.id;
		if (!/^[0-9a-f]{32}$/.test(id ?? "")) throw new Error(`Couldn't read the new Hyperdrive config's ID for ${body.name}.`);
		config = config.replace(`id: "${PLACEHOLDERS[h.binding]}"`, `id: "${id}"`);
		writeFileSync(configPath, config);
		console.log(`   created Hyperdrive ${body.name} (${id}), caching off`);
	}
}

async function deploy(name, step) {
	const args = ["run", "deploy"];
	const env = { ...process.env };
	let secretsFile;
	if (!workerExists(step)) {
		// The file only names the secrets; the values come from the environment,
		// which cf lets override the file, so nothing secret touches the disk.
		const names = ["BETTER_AUTH_SECRET", ...(step.databaseUrlSecret ? ["DATABASE_URL"] : [])];
		secretsFile = join(tmpdir(), `learn-mcp-${name}-secrets.env`);
		writeFileSync(secretsFile, names.map((n) => `${n}=`).join("\n"));
		env.BETTER_AUTH_SECRET = randomBytes(32).toString("base64url");
		if (step.databaseUrlSecret) env.DATABASE_URL = neonConnectionString(step.branch, "neondb", { pooled: true });
		args.push("--", "--secrets-file", secretsFile);
		console.log(`   first deploy: uploading ${names.join(" and ")}`);
	}
	try {
		execFileSync("npm", args, { cwd: join(ROOT, step.dir), env, shell: true, stdio: ["ignore", "ignore", "inherit"] });
	} finally {
		if (secretsFile) rmSync(secretsFile, { force: true });
	}
	console.log(`   deployed https://learn-mcp-step-${name}.haseb842.workers.dev/mcp`);
}

const chosen = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(STEPS);
for (const name of chosen) {
	const step = STEPS[name];
	if (!step) throw new Error(`No step ${name}: use 04 to 10.`);
	console.log(`== step ${name}`);
	if (step.hyperdrive) await createHyperdriveConfigs(name, step);
	await deploy(name, step);
}
console.log("\nDone. Commit the Hyperdrive IDs this wrote into the steps' cloudflare.config.ts files.");
