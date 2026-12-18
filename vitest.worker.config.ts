import { cloudflareTest } from "@cloudflare/vitest-plugin"
import { defineConfig } from "vitest/config"

// wiki-end Worker tests: run inside workerd against a real SQLite Durable Object.
export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
      miniflare: {
        bindings: {
          OWNER_PASSWORD: "correct horse battery staple",
          // Fake test value for /api/skill-upload (skill-upload.worker.test.ts).
          SKILL_UPLOAD_TOKEN: "test-upload-key-0123456789abcdefghijklmnop",
        },
        kvNamespaces: ["OAUTH_KV"],
      },
    }),
  ],
  test: {
    include: ["web/worker/test/**/*.worker.test.ts"],
    // The first test in each file starts workerd and loads the Worker.
    testTimeout: 30_000,
    // beforeEach hooks that sign in also wait for that start (default 10 s).
    hookTimeout: 30_000,
  },
})
