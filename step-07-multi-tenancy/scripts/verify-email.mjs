// Marks a user's email as verified on the deployed server, so they can accept
// a company invitation sent to it.
//
//   npm run auth:verify-email -- --email them@example.com
//
// This server sends no email, so it can't verify an address itself, and an
// invitation can only be accepted by a signed-in user whose verified email
// matches it (TENANCY.md). Until email sending exists, an operator verifies the
// address another way (for example, the person confirms it on a call) and then
// runs this. It changes only that one user's emailVerified flag.

import { parseArgs } from "node:util";
import { queryAuthDatabase, sqlString } from "./lib.mjs";

const { values } = parseArgs({ options: { email: { type: "string" } } });
if (!values.email) {
	console.error("Usage: --email them@example.com");
	process.exit(1);
}

queryAuthDatabase(`update "user" set "emailVerified" = 1 where email = ${sqlString(values.email)}`);
const [row] = queryAuthDatabase(`select "emailVerified" as verified from "user" where email = ${sqlString(values.email)}`);
console.log(row ? `${values.email} is ${row.verified ? "verified" : "still not verified"}.` : `No user ${values.email} yet: they need to sign up first.`);
