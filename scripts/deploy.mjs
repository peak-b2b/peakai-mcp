// Deploys the worker with the short git commit baked in, so /healthz and the
// MCP serverInfo show exactly which build is live.
// Usage: npm run deploy
import { execFileSync } from "node:child_process";

function shortCommit() {
  // Cloudflare Workers Builds sets this; locally fall back to git.
  const ci = process.env.WORKERS_CI_COMMIT_SHA;
  if (ci) return ci.slice(0, 7);
  try {
    return execFileSync("git", ["rev-parse", "--short=7", "HEAD"], { encoding: "utf8" }).trim();
  } catch {
    return "unknown";
  }
}

const commit = shortCommit();
if (!/^[0-9a-f]{7}$|^unknown$/.test(commit)) {
  console.error(`Unexpected commit value: ${commit}`);
  process.exit(1);
}
console.log(`Deploying peakai-mcp at commit ${commit}`);

execFileSync(
  "npx",
  ["wrangler", "deploy", "--define", `__BUILD_COMMIT__:"${commit}"`, ...process.argv.slice(2)],
  { stdio: "inherit" },
);
