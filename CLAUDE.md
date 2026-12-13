# peakai-mcp

## Versioning (every update)

- Every change that will be deployed bumps `version` in `package.json` (and the matching two lines at the top of `package-lock.json`). Patch for fixes, minor for new tools or behaviour.
- `package.json` is the only place the version lives. `src/version.ts` reads it for `/healthz`, `GET /mcp` and the MCP `serverInfo`.
- Deploy with `npm run deploy`. It bakes the short git commit in, so `https://mcp.linkedinenrich.com/healthz` shows what is live, e.g. `{"ok":true,"version":"0.2.0","commit":"abc1234"}`. A bare `wrangler deploy` works but shows `"commit":"unknown"`.
- Main does not auto-deploy. Nothing goes live without Bob's ok.
