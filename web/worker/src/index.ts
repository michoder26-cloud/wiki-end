// wiki-end Worker entry. One Worker, one Durable Object:
//   /mcp            remote MCP server, needs an OAuth token (OAuthProvider checks it)
//   /authorize …    OAuth sign-in and consent for MCP clients
//   /login /api/*   owner sign-in and the data API used by the browser app
//   everything else the static app (served by Workers Static Assets)
import { OAuthProvider } from "@cloudflare/workers-oauth-provider"
import { app } from "./app"
import { clientKey, wiki } from "./auth"
import type { Gate } from "./guard"
import { mcpApi } from "./mcp"
import { SCOPES } from "./oauth-ui"

export { WikiStore } from "./store"

/**
 * Every token is bound to the MCP URL it was issued for (RFC 8707). Each owner
 * deploys to their own address (workers.dev or a custom domain), so the
 * provider is built for the request's origin, as the library's migration
 * guide describes for Workers served on several hostnames.
 */
function buildProvider(origin: string): OAuthProvider<Env> {
  return new OAuthProvider<Env>({
    apiRoute: "/mcp",
    apiHandler: mcpApi,
    defaultHandler: app,
    authorizeEndpoint: "/authorize",
    tokenEndpoint: "/oauth/token",
    clientRegistrationEndpoint: "/oauth/register",
    resourceMetadata: { resource: `${origin}/mcp` },
    // The consent page picks the scopes, so no requiredScopes (see the library
    // docs); every MCP tool checks the granted scopes itself.
    scopesSupported: [...SCOPES],
    // Claude and other MCP clients may identify themselves with a metadata URL.
    clientIdMetadataDocumentEnabled: true,
    // Keep no "last good" copy of those documents in KV: anyone can make the
    // token endpoint look a metadata URL up, and KV allows 1,000 writes a day.
    clientIdMetadataDocumentFallback: false,
    accessTokenTTL: 60 * 60,
    refreshTokenTTL: 30 * 24 * 60 * 60,
  })
}

const MAX_CACHED_ORIGINS = 8
const providers = new Map<string, OAuthProvider<Env>>()

function providerFor(origin: string): OAuthProvider<Env> {
  let p = providers.get(origin)
  if (!p) {
    if (providers.size >= MAX_CACHED_ORIGINS) providers.clear()
    p = buildProvider(origin)
    providers.set(origin, p)
  }
  return p
}

function tooMany(gate: Gate): Response {
  return Response.json(
    { error: "temporarily_unavailable", error_description: "Too many requests. Try again later." },
    { status: 429, headers: { "Retry-After": String(gate.retryAfterSeconds), "Cache-Control": "no-store" } },
  )
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url)
    const provider = providerFor(url.origin)
    if (request.method !== "POST") return provider.fetch(request, env, ctx)

    // OAuth endpoints anyone can call write to KV (1,000 writes a day on the
    // free plan), so they are limited here, counted in the Durable Object.
    if (url.pathname === "/oauth/register") {
      const gate = await wiki(env).rateTake("register", await clientKey(request))
      if (!gate.allowed) return tooMany(gate)
      return provider.fetch(request, env, ctx)
    }
    if (url.pathname === "/oauth/token") {
      const key = await clientKey(request)
      const gate = await wiki(env).rateAllowed("token-failure", key)
      if (!gate.allowed) return tooMany(gate)
      const res = await provider.fetch(request, env, ctx)
      if (res.status >= 400) await wiki(env).rateRecord("token-failure", key)
      return res
    }
    return provider.fetch(request, env, ctx)
  },
} satisfies ExportedHandler<Env>
