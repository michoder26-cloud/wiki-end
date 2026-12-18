// Secrets and helpers that `wrangler types` cannot see in wrangler.jsonc.
import type { OAuthHelpers } from "@cloudflare/workers-oauth-provider"

declare global {
  interface Env {
    /** The owner's password, set as a Worker secret. At least 12 characters. Optional when Google sign-in is set up. */
    OWNER_PASSWORD?: string
    /** Google sign-in (google.ts): the OAuth client from Google Cloud, and the one Google account allowed in. */
    GOOGLE_CLIENT_ID?: string
    GOOGLE_CLIENT_SECRET?: string
    OWNER_EMAIL?: string
    /** Optional: the owner's Google account id ("sub"); when set it must match too. */
    OWNER_GOOGLE_SUB?: string
    /** Optional secret key (32+ chars) for /api/skill-upload: copy a skills folder from the owner's computer. Off when unset. */
    SKILL_UPLOAD_TOKEN?: string
    /** Injected by OAuthProvider into the default handler's env. */
    OAUTH_PROVIDER: OAuthHelpers
  }
}
export {}
