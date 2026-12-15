// Server-rendered pages: sign-in and the MCP consent screen.
// Everything that may come from a request or an OAuth client is escaped.
import type { ConsentDescription } from "@cloudflare/workers-oauth-provider"

export const escapeHtml = (value: string) => value.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)

const STYLE = `
:root{color-scheme:light dark;--ink:#1b1b1a;--muted:#62615c;--line:#d9d6cf;--bg:#f7f5f0;--card:#fff;--accent:#1d4f91}
@media(prefers-color-scheme:dark){:root{--ink:#ecebe6;--muted:#a3a19a;--line:#3a3935;--bg:#171715;--card:#21211e;--accent:#8fb4ea}}
*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;background:var(--bg);color:var(--ink);
font:16px/1.5 ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif}
main{width:min(400px,calc(100vw - 32px));background:var(--card);border:1px solid var(--line);border-radius:10px;padding:28px}
h1{font-size:20px;margin:0 0 6px}p{margin:0 0 14px;color:var(--muted)}strong{color:var(--ink)}
label{display:block;font-size:14px;margin:16px 0 6px}
input[type=password]{width:100%;padding:10px 12px;border:1px solid var(--line);border-radius:6px;background:transparent;color:inherit;font:inherit}
input:focus-visible,button:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.row{display:flex;gap:10px;margin-top:20px}
button{flex:1;padding:10px 14px;border-radius:6px;border:1px solid var(--accent);background:var(--accent);color:#fff;font:inherit;font-weight:600;cursor:pointer}
button.secondary{background:transparent;color:var(--ink);border-color:var(--line)}
.error{color:#b3261e;font-size:14px;margin-top:12px}.warn{border-left:3px solid #b26a00;padding-left:10px}
a.google{display:flex;justify-content:center;align-items:center;gap:10px;margin-top:20px;padding:10px 14px;border-radius:6px;border:1px solid var(--line);color:var(--ink);text-decoration:none;font-weight:600}
a.google:hover{border-color:var(--accent)}a.google:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.or{display:flex;align-items:center;gap:10px;margin:20px 0 0;font-size:13px;color:var(--muted)}.or::before,.or::after{content:"";flex:1;border-top:1px solid var(--line)}
.scope{display:flex;gap:8px;align-items:flex-start;font-size:15px;margin:6px 0;color:var(--ink)}
`

export function htmlResponse(body: string, init: { status?: number; csp?: string; headers?: Headers } = {}): Response {
  const headers = init.headers ?? new Headers()
  headers.set("Content-Type", "text/html; charset=utf-8")
  headers.set("Cache-Control", "no-store")
  headers.set("X-Frame-Options", "DENY")
  headers.set("X-Content-Type-Options", "nosniff")
  // Not "no-referrer": with it Chrome sends "Origin: null" on form posts and the
  // same-origin (CSRF) check would refuse the site's own sign-in form.
  headers.set("Referrer-Policy", "same-origin")
  headers.set(
    "Content-Security-Policy",
    init.csp ?? "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
  )
  return new Response(body, { status: init.status ?? 200, headers })
}

function shell(title: string, inner: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex"><title>${escapeHtml(title)}</title><style>${STYLE}</style></head>
<body><main>${inner}</main></body></html>`
}

export function loginPage(opts: { next: string; error?: string; password: boolean; google: boolean; googleProblems?: string[] }): string {
  if (!opts.password && !opts.google) {
    return shell(
      "wiki-end is not set up",
      `<h1>Choose how you sign in</h1><p>This wiki has no way to sign in yet. In your Cloudflare dashboard, open this Worker and go to
<strong>Settings → Variables and secrets</strong>. Then either add <strong>GOOGLE_CLIENT_ID</strong>, <strong>GOOGLE_CLIENT_SECRET</strong> and
<strong>OWNER_EMAIL</strong> (your Google address) to sign in with Google, or add <strong>OWNER_PASSWORD</strong> with at least 12 characters. Then reload this page.</p>${
        opts.googleProblems?.length
          ? `<p class="warn">Google sign-in is not ready yet:</p><ul>${opts.googleProblems.map((p) => `<li>${escapeHtml(p)}</li>`).join("")}</ul><p>Set the setting again with <strong>npx wrangler secret put</strong> and its name.</p>`
          : ""
      }`,
    )
  }
  const error = opts.error ? `<p class="error" role="alert">${escapeHtml(opts.error)}</p>` : ""
  const google = opts.google
    ? `<a class="google" href="/login/google?next=${escapeHtml(encodeURIComponent(opts.next))}">Sign in with Google</a>`
    : ""
  const password = opts.password
    ? `${opts.google ? `<p class="or">or with the password</p>` : ""}<form method="post" action="/login">
<input type="hidden" name="next" value="${escapeHtml(opts.next)}">
<label for="password">Password</label>
<input id="password" name="password" type="password" autocomplete="current-password" required${opts.google ? "" : " autofocus"}>
<div class="row"><button type="submit"${opts.google ? ' class="secondary"' : ""}>Sign in</button></div>
</form>`
    : ""
  const intro = opts.google ? "This wiki is private. Sign in with the owner's Google account." : "This wiki is private. Enter the owner password."
  return shell("Sign in · wiki-end", `<h1>Sign in</h1><p>${intro}</p>${error}${google}${password}`)
}

const SCOPE_TEXT: Record<string, string> = {
  "wiki:read": "Read your wiki pages and files",
  "wiki:write": "Create and change wiki pages",
}

export function consentPage(details: ConsentDescription, handle: string, ticked: ReadonlySet<string> = new Set(details.scope)): string {
  const name = escapeHtml(details.clientName)
  const origin = details.clientDomain
    ? `Published by <strong>${escapeHtml(details.clientDomain)}</strong>.`
    : "This app registered itself, so its name is not verified."
  const scopes = details.scope
    .map((s) => {
      const label = SCOPE_TEXT[s] ?? s
      const locked = s === "wiki:read"
      return `<label class="scope"><input type="checkbox" name="scope" value="${escapeHtml(s)}"${locked || ticked.has(s) ? " checked" : ""}${locked ? " disabled" : ""}> ${escapeHtml(label)}</label>${
        locked ? `<input type="hidden" name="scope" value="wiki:read">` : ""
      }`
    })
    .join("")
  return shell(
    `Allow ${details.clientName}?`,
    `<h1>Allow ${name} to use your wiki?</h1>
<p>${origin} Access will be sent to <strong>${escapeHtml(details.redirectHost)}</strong>.</p>
${details.redirectIsLoopback ? `<p class="warn">This sends access to a program on your own computer. Continue only if you just started connecting from it.</p>` : ""}
<form method="post" action="/authorize">
<input type="hidden" name="handle" value="${escapeHtml(handle)}">
${scopes}
<div class="row"><button class="secondary" name="decision" value="deny">Deny</button><button name="decision" value="approve">Allow</button></div>
</form>`,
  )
}

export function messagePage(title: string, text: string): string {
  return shell(title, `<h1>${escapeHtml(title)}</h1><p>${escapeHtml(text)}</p>`)
}
