# peakai-mcp

## Versioning (every update)

- Every change that will be deployed bumps the version, in the same PR. Run one command, which updates `package.json` and `package-lock.json` (no git tag, no commit):
  - `npm run release:patch` for fixes (2.1.0 -> 2.1.1)
  - `npm run release:minor` for new tools or behaviour (2.1.1 -> 2.2.0)
  - `npm run release:major` for breaking changes (2.2.0 -> 3.0.0)
- `package.json` is the only place the version lives. `src/version.ts` reads it for `/healthz`, `GET /mcp` and the MCP `serverInfo`.
- Deploy with `npm run deploy`. It bakes the short git commit in, so `https://mcp.linkedinenrich.com/healthz` shows what is live, e.g. `{"ok":true,"version":"2.1.1","commit":"abc1234"}`. A bare `wrangler deploy` works but shows `"commit":"unknown"`.
- Cloudflare Workers Builds deploys main automatically on every merge, running `npm run deploy`. So merging a PR puts it live. Nothing merges without Bob's ok.
