// GET/POST /authorize: the owner signs in (same password as the app), then
// sees which app wants access and where the access goes, and allows or denies.
// Built on the library's consent helpers (docs/consent-page.md).
import { AuthorizationError, CimdFetchError } from "@cloudflare/workers-oauth-provider"
import { isSameOrigin, isSignedIn, passwordConfigured } from "./auth"
import { consentPage, htmlResponse, messagePage } from "./pages"

export const SCOPES = ["wiki:read", "wiki:write"] as const
export const OWNER_USER_ID = "owner"

/** No form-action here: Chrome applies it to the redirect back to the client. */
const CONSENT_CSP = "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'"

function errorPage(error: unknown): Response {
  if (error instanceof AuthorizationError && error.redirectTo) {
    return new Response(null, { status: 302, headers: { Location: error.redirectTo } })
  }
  if (error instanceof AuthorizationError) {
    return htmlResponse(messagePage("Could not connect", error.description ?? "This request is not valid. Start connecting again from the app."), {
      status: 400,
    })
  }
  if (error instanceof CimdFetchError) {
    return htmlResponse(messagePage("Could not connect", "This app could not be verified. Try again later."), { status: 400 })
  }
  throw error
}

export async function handleAuthorize(request: Request, env: Env): Promise<Response> {
  const oauth = env.OAUTH_PROVIDER
  const url = new URL(request.url)
  try {
    if (request.method === "GET") {
      // Sign-in first: looking the client up can fetch its metadata URL and
      // write to KV, which strangers must not be able to trigger.
      if (!passwordConfigured(env) || !(await isSignedIn(env, request))) {
        return new Response(null, { status: 303, headers: { Location: `/login?next=${encodeURIComponent(url.pathname + url.search)}` } })
      }
      const authRequest = await oauth.parseAuthRequest(request)
      const details = await oauth.describeConsent(authRequest)
      // Both scopes are offered; reading is always part of it, and writing is
      // ticked only when the app asked for it.
      const requested = new Set(details.scope)
      details.scope = [...SCOPES]
      const ticked = new Set(SCOPES.filter((s) => s === "wiki:read" || requested.has(s)))
      const consent = await oauth.beginConsent(authRequest)
      return htmlResponse(consentPage(details, consent.handle, ticked), { csp: CONSENT_CSP, headers: consent.headers })
    }
    if (request.method === "POST") {
      if (!isSameOrigin(request)) return htmlResponse(messagePage("Request refused", "Use the page this site showed you."), { status: 403 })
      if (!(await isSignedIn(env, request))) {
        return htmlResponse(messagePage("Signed out", "Sign in again, then start connecting again from the app."), { status: 401 })
      }
      const form = await request.formData()
      const handle = String(form.get("handle") ?? "")
      if (form.get("decision") !== "approve") {
        const denied = await oauth.denyConsent(request, handle)
        return new Response(null, { status: 302, headers: denied.headers })
      }
      const ticked = form.getAll("scope").map(String).filter((s) => (SCOPES as readonly string[]).includes(s))
      const scope = [...new Set(["wiki:read", ...ticked])]
      const approved = await oauth.approveConsent(request, handle, { scope })
      const { redirectTo } = await oauth.completeAuthorization({
        request: approved.request,
        userId: OWNER_USER_ID,
        metadata: { approvedAt: Date.now() },
        scope: approved.request.scope,
        props: { owner: true },
      })
      approved.headers.set("Location", redirectTo)
      return new Response(null, { status: 302, headers: approved.headers })
    }
    return new Response(null, { status: 405, headers: { Allow: "GET, POST" } })
  } catch (error) {
    return errorPage(error)
  }
}

