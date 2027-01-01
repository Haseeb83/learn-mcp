// Applies the migrations in db/migrations/ to every tenant database: the shared
// one (DATABASE_URL) and each dedicated one (every DEDICATED_DATABASE_URL_<NAME>),
// so tools never depend on which tier a company is on.
//
//   npm run db:migrate         with the URLs from .dev.vars (this step's branch)

import { migrate } from "./migrate.mjs";

const PREFIX = "DEDICATED_DATABASE_URL_";
const targets = [
	["shared", process.env.DATABASE_URL],
	...Object.entries(process.env)
		.filter(([name]) => name.startsWith(PREFIX))
		.map(([name, url]) => [`dedicated ${name.slice(PREFIX.length).toLowerCase()}`, url]),
];

for (const [name, url] of targets) {
	if (!url) {
		console.error(`No connection string for the ${name} database.`);
		process.exit(1);
	}
	console.log(`== ${name}`);
	try {
		await migrate(url, (line) => console.log(`   ${line}`));
	} catch (error) {
		console.error(`   ${error.message}`);
		process.exit(1);
	}
}
