# Step 01 notes

**Live MCP URL:** https://learn-mcp-step-01.haseb842.workers.dev/mcp

A minimal remote MCP server on Cloudflare Workers with two tools, `greet` and `get_time`, served statelessly at `/mcp` with `createMcpHandler` (`agents/mcp/server`) and MCP SDK v2 (`@modelcontextprotocol/server`).

## Run, test and deploy

Run these from `step-01-hello-world/`. Claude runs the `cf` commands, and I approve them.

| Command | What it does |
| --- | --- |
| `npm install` | Installs the pinned dependencies (`workerd` and `esbuild` install scripts are allowed in `package.json`) |
| `npm run dev` | Starts the Worker locally with `cf dev` at `http://localhost:5173/mcp` |
| `npm test` | Runs the Vitest tests in the Workers runtime (20 concurrent `greet` calls, and a 404 outside `/mcp`) |
| `npm run typecheck` | Generates Worker types (`cf workers types`) and type-checks with `tsc` |
| `npm run deploy` | Builds and deploys the Worker `learn-mcp-step-01` with `cf deploy` |

To inspect it locally, run `npx @modelcontextprotocol/inspector`, choose **Streamable HTTP**, and connect to `http://localhost:5173/mcp`.

## Files

- `src/index.ts`: creates the MCP handler once and routes `/mcp` to it (404 elsewhere)
- `src/server.ts`: `createServer()` builds a fresh `McpServer` for every request
- `src/tools/greet.ts`, `src/tools/get-time.ts`: the two tools, each with Zod input and output schemas and annotations
- `test/stateless.test.ts`: proves concurrent requests don't share state

## Clients tested

- [x] ChatGPT (custom MCP server, named "Greeting"): `greet` and `get_time` both called the server ("Used Greeting"). Select @Greeting first, or ChatGPT answers on its own
- [ ] Claude (custom connector): not tested yet
- [x] `chatgpt.png` saved
- [ ] `claude.png` saved

## Practice questions

Practice: <!-- e.g. 1 B, 2 D, 3 A, ... answer without AI, then mark them -->

## Reflection

<!-- Three lines in your own words. -->
- What I learned:
- What was hard, and how I got past it:
- What I will learn next on my own:
