import pkg from "../package.json";

// Set at deploy time by scripts/deploy.mjs (wrangler --define). Missing in
// `wrangler dev` or a bare `wrangler deploy`, so fall back to "unknown".
declare const __BUILD_COMMIT__: string | undefined;

export const VERSION: string = pkg.version;
export const COMMIT: string =
  typeof __BUILD_COMMIT__ === "string" && __BUILD_COMMIT__ ? __BUILD_COMMIT__ : "unknown";
