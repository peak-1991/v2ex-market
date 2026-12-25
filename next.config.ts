import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import type { NextConfig } from "next";
import { initOpenNextCloudflareForDev } from "@opennextjs/cloudflare";

// Expose wrangler bindings (D1 `DB`) to `next dev` through wrangler's local
// platform proxy, persisted under .wrangler/state/v3.
initOpenNextCloudflareForDev();

// Pin Turbopack's root to this project so a stray lockfile in a parent
// directory (e.g. the user's home folder) can't widen the inferred workspace.
const projectRoot = dirname(fileURLToPath(import.meta.url));

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  turbopack: {
    root: projectRoot,
  },
};

export default nextConfig;
