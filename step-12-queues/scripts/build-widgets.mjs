// Builds each widget in widgets/<name>/ into one self-contained HTML file,
// widgets/dist/<name>/index.html: React, the ext-apps runtime, the widget's
// code and its CSS are all inlined. The host shows it in a sandboxed iframe
// whose security policy blocks loading anything from other sites, so a
// widget that needs a CDN would render blank. The server serves these files
// as ui:// resources (src/widgets.ts).
//
//   npm run build:widgets      (also run before dev, test and deploy)

import { readdirSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { build } from "vite";
import { viteSingleFile } from "vite-plugin-singlefile";

const widgetsDir = fileURLToPath(new URL("../widgets/", import.meta.url));
const widgets = readdirSync(widgetsDir).filter((name) => !["dist", "shared"].includes(name) && statSync(`${widgetsDir}${name}`).isDirectory());

for (const name of widgets) {
	await build({
		configFile: false,
		root: `${widgetsDir}${name}`,
		logLevel: "warn",
		plugins: [react(), viteSingleFile()],
		build: { outDir: `${widgetsDir}dist/${name}`, emptyOutDir: true },
	});
	const size = statSync(`${widgetsDir}dist/${name}/index.html`).size;
	console.log(`built ${name}: ${(size / 1024).toFixed(0)} KB`);
}
