// Secrets and helpers that `wrangler types` cannot see in wrangler.jsonc.
import type { OAuthHelpers } from "@cloudflare/workers-oauth-provider"

declare global {
  interface Env {
    /** The owner's password, set as a Worker secret. At least 12 characters. */
    OWNER_PASSWORD: string
    /** Injected by OAuthProvider into the default handler's env. */
    OAUTH_PROVIDER: OAuthHelpers
  }
}
export {}
