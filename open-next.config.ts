import { defineCloudflareConfig } from "@opennextjs/cloudflare";

// The dashboard is fully dynamic (SSR + route handlers). Market-data caching
// lives in the app's own in-memory TTL cache. The only binding is D1 `DB`
// (see wrangler.jsonc), used for the V2EX bound-wallet mapping and slow crawl
// queue; the app degrades gracefully when it is unavailable.
export default defineCloudflareConfig({});
