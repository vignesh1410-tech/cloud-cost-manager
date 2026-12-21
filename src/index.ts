import {
  allowLoginAttempt,
  authMode,
  checkPassword,
  clearSessionCookie,
  createSessionCookie,
  isAuthenticated,
} from "./auth";
import { readAllocation, validateRules, writeAllocation } from "./allocation";
import { GUIDES, SIGNIN_STEPS } from "./guides";
import { handleMcp } from "./mcp";
import { loginPage, setupPage } from "./pages";
import { PROVIDERS } from "./providers";
import {
  clearNonceCookie,
  connectedGroups,
  disconnectOAuth,
  finishOAuth,
  isOAuthGroup,
  OAUTH,
  oauthAvailable,
  readOAuth,
  redirectUri,
  startOAuth,
  type OAuthGroup,
} from "./oauth";
import { isEnabled, keyConfigured, readSettings, secretValue, setProviderEnabled } from "./settings";
import { deleteSnapshot, dueProviders, isConfigured, readAll, readSnapshot, refreshProvider } from "./store";
import { readSubscriptions, validateSubscriptions, writeSubscriptions } from "./subscriptions";

/** Files that carry no cost data and are needed by the sign-in page. */
const PUBLIC_ASSETS = new Set(["/styles.css", "/theme.js", "/favicon.svg"]);

const SECURITY_HEADERS: Record<string, string> = {
  "Content-Security-Policy":
    "default-src 'self'; script-src 'self'; style-src 'self'; style-src-attr 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "X-Frame-Options": "DENY",
  "Strict-Transport-Security": "max-age=31536000",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
  "X-Robots-Tag": "noindex, nofollow",
};

function withHeaders(res: Response, extra: Record<string, string> = {}): Response {
  const out = new Response(res.body, res);
  for (const [k, v] of Object.entries({ ...SECURITY_HEADERS, ...extra })) out.headers.set(k, v);
  return out;
}

function html(body: string, status = 200, extra: Record<string, string> = {}): Response {
  return withHeaders(
    new Response(body, {
      status,
      headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" },
    }),
    extra,
  );
}

function json(data: unknown, status = 200): Response {
  return withHeaders(
    new Response(JSON.stringify(data), {
      status,
      headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
    }),
  );
}

function redirect(location: string, extra: Record<string, string> = {}): Response {
  return withHeaders(new Response(null, { status: 303, headers: { Location: location } }), extra);
}

async function handleLogin(request: Request, env: Env): Promise<Response> {
  if (request.method === "GET") return html(loginPage());
  if (!(await allowLoginAttempt(env, request))) {
    return html(loginPage("Too many attempts. Try again in 15 minutes."), 429);
  }
  const form = await request.formData();
  const password = String(form.get("password") ?? "");
  if (password.length === 0 || password.length > 256 || !(await checkPassword(env, password))) {
    return html(loginPage("Wrong password."), 401);
  }
  return redirect("/", { "Set-Cookie": await createSessionCookie(env) });
}

/**
 * Manual refresh, one provider per request. POST {} returns the providers that may be fetched
 * now; the page then POSTs {id} for each in turn. One provider per request keeps every
 * invocation under the Free plan's limit of 50 outgoing requests.
 */
async function handleRefresh(request: Request, env: Env): Promise<Response> {
  // Custom header: a cross-site form cannot set it, so this blocks CSRF.
  if (request.headers.get("X-Requested-With") !== "ccm") return json({ error: "Bad request" }, 400);
  let body: { id?: unknown } = {};
  try {
    body = await request.json();
  } catch {
    /* empty body: list mode */
  }
  const due = await dueProviders(env, "manual");
  if (body.id === undefined) return json({ ids: due.map((p) => p.id) });
  const p = due.find((x) => x.id === body.id);
  if (!p) return json({ error: "Refreshed recently. Try again later." }, 429);
  const snap = await refreshProvider(env, p);
  return json({ id: p.id, status: snap.status });
}

async function oauthInfo(env: Env, group: OAuthGroup, origin: string) {
  const s = OAUTH[group];
  const rec = oauthAvailable(env, group) ? await readOAuth(env, group) : null;
  return {
    group,
    name: s.name,
    // The OAuth app's client ID and secret are set, so "Sign in" can be offered.
    available: oauthAvailable(env, group),
    // Only whether a sign-in is stored and a display label. Tokens never leave the Worker.
    connected: Boolean(rec),
    label: rec?.label,
    connectedAt: rec?.connectedAt,
    secrets: [s.clientIdSecret, s.clientSecretSecret, ...(s.requires ?? [])].map((name) => ({
      name,
      set: secretValue(env, name) !== undefined,
    })),
    redirectUri: redirectUri(origin, group),
    registerUrl: s.registerUrl,
    // Provider sign-in that cannot be revoked from here (no revoke endpoint): say where to do it.
    revocable: Boolean(s.revokeUrl),
    steps: SIGNIN_STEPS[group],
  };
}

async function settingsList(env: Env, origin: string) {
  const settings = await readSettings(env);
  const groups = await connectedGroups(env);
  const providers = await Promise.all(
    PROVIDERS.map(async (p) => {
      const configured = await isConfigured(env, p, groups);
      const snap = configured ? await readSnapshot(env, p) : null;
      return {
        id: p.id,
        name: p.name,
        category: p.category,
        enabled: isEnabled(settings, p),
        configured,
        status: !configured ? "not_connected" : snap ? snap.status : "pending",
        message: snap?.status === "error" ? snap.message : undefined,
        lastRefresh: snap?.status === "ok" ? snap.fetchedAt : undefined,
        schedule: p.schedule,
        // Only whether each secret is set. Values never leave the Worker.
        secrets: [
          ...p.setup.secrets.map((name) => ({ name, required: true, set: secretValue(env, name) !== undefined })),
          ...(p.setup.optional ?? []).map((name) => ({
            name,
            required: false,
            set: secretValue(env, name) !== undefined,
          })),
        ],
        hint: p.setup.hint,
        docs: p.setup.docs,
        notes: p.notes,
        guide: GUIDES[p.id],
        // How this provider is connected: by API key, by sign-in, or not at all.
        via: keyConfigured(env, p) ? "key" : configured ? "oauth" : undefined,
        oauth: p.oauth ? await oauthInfo(env, p.oauth, origin) : undefined,
      };
    }),
  );
  return {
    providers,
    updatedAt: settings.updatedAt,
    authMode: authMode(env),
    // Whether the AI connection is on, never the token.
    mcpEnabled: secretValue(env, "MCP_TOKEN") !== undefined,
  };
}

async function handleSettingsUpdate(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  if (request.headers.get("X-Requested-With") !== "ccm") return json({ error: "Bad request" }, 400);
  let body: { id?: unknown; enabled?: unknown };
  try {
    body = await request.json();
  } catch {
    return json({ error: "Invalid JSON" }, 400);
  }
  const p = PROVIDERS.find((x) => x.id === body.id);
  if (!p || typeof body.enabled !== "boolean") return json({ error: "Unknown provider or bad value" }, 400);
  await setProviderEnabled(env, p.id, body.enabled);
  // Switching on a connected free provider that has no data yet: fetch it now in the background.
  if (body.enabled && p.schedule === "frequent" && (await isConfigured(env, p)) && !(await readSnapshot(env, p))) {
    ctx.waitUntil(refreshProvider(env, p).then(() => undefined));
  }
  return json(await settingsList(env, new URL(request.url).origin));
}

async function handleAllocationUpdate(request: Request, env: Env): Promise<Response> {
  if (request.headers.get("X-Requested-With") !== "ccm") return json({ error: "Bad request" }, 400);
  if (Number(request.headers.get("Content-Length") ?? "0") > 32_000) return json({ error: "Too large" }, 413);
  let body: { rules?: unknown };
  try {
    body = await request.json();
  } catch {
    return json({ error: "Invalid JSON" }, 400);
  }
  const rules = validateRules(
    body.rules,
    PROVIDERS.map((p) => p.id),
  );
  if (typeof rules === "string") return json({ error: rules.charAt(0).toUpperCase() + rules.slice(1) + "." }, 400);
  return json(await writeAllocation(env, rules));
}

async function handleSubscriptionsUpdate(request: Request, env: Env): Promise<Response> {
  if (request.headers.get("X-Requested-With") !== "ccm") return json({ error: "Bad request" }, 400);
  if (Number(request.headers.get("Content-Length") ?? "0") > 32_000) return json({ error: "Too large" }, 413);
  let body: { items?: unknown };
  try {
    body = await request.json();
  } catch {
    return json({ error: "Invalid JSON" }, 400);
  }
  const items = validateSubscriptions(body.items);
  if (typeof items === "string") return json({ error: items.charAt(0).toUpperCase() + items.slice(1) + "." }, 400);
  return json(await writeSubscriptions(env, items));
}

/** Same-site page that moves on to Settings, so the Strict session cookie is sent again. */
function backToSettings(message: string, ok: boolean): Response {
  const target = `/settings?signin=${ok ? "ok" : "error"}#providers`;
  const esc = message.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  return html(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">` +
      `<meta http-equiv="refresh" content="${ok ? 0 : 6};url=${target}"><title>Sign-in · Cloud Cost Manager</title>` +
      `<link rel="stylesheet" href="/styles.css"></head><body class="gate"><main class="gate-card"><h1>${ok ? "Signed in" : "Sign-in failed"}</h1>` +
      `<p>${esc}</p><p><a href="${target}">Back to Settings</a></p></main></body></html>`,
    ok ? 200 : 400,
    { "Set-Cookie": clearNonceCookie },
  );
}

function handleOAuthStart(env: Env, path: string, origin: string): Promise<Response> | Response {
  const group = path.slice("/oauth/start/".length);
  if (!isOAuthGroup(group) || !oauthAvailable(env, group)) return html("<!doctype html><p>Not set up.</p>", 404);
  return startOAuth(env, group, origin).then(({ location, cookie }) => redirect(location, { "Set-Cookie": cookie }));
}

async function handleOAuthCallback(request: Request, env: Env, path: string): Promise<Response> {
  const group = path.slice("/oauth/callback/".length);
  if (!isOAuthGroup(group) || !oauthAvailable(env, group)) return html("<!doctype html><p>Not found.</p>", 404);
  try {
    const rec = await finishOAuth(env, group, request);
    // Clear any old snapshot; the next refresh (cron within 10 minutes, or Refresh) fetches with the sign-in.
    for (const p of PROVIDERS) if (p.oauth === group && !keyConfigured(env, p)) await deleteSnapshot(env, p);
    return backToSettings(`Signed in with ${OAUTH[group].name}${rec.label ? ` (${rec.label})` : ""}.`, true);
  } catch (err) {
    return backToSettings(err instanceof Error ? err.message : "Sign-in failed.", false);
  }
}

async function handleDisconnect(request: Request, env: Env, origin: string): Promise<Response> {
  if (request.headers.get("X-Requested-With") !== "ccm") return json({ error: "Bad request" }, 400);
  let body: { group?: unknown } = {};
  try {
    body = await request.json();
  } catch {
    return json({ error: "Invalid JSON" }, 400);
  }
  const group = String(body.group ?? "");
  if (!isOAuthGroup(group)) return json({ error: "Unknown provider" }, 400);
  await disconnectOAuth(env, group);
  // Costs fetched with that sign-in are deleted too, unless an API key still connects the provider.
  for (const p of PROVIDERS) if (p.oauth === group && !keyConfigured(env, p)) await deleteSnapshot(env, p);
  return json(await settingsList(env, origin));
}

export default {
  async fetch(request, env, ctx): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;

    if (PUBLIC_ASSETS.has(path)) return withHeaders(await env.ASSETS.fetch(request));
    // MCP has its own bearer token (MCP_TOKEN) and is off without it.
    if (path === "/mcp") return withHeaders(await handleMcp(request, env));

    const mode = authMode(env);
    if (mode === "none") return html(setupPage(), 503);
    // The provider sends the browser back here from its own site, so the SameSite=Strict session
    // cookie is not sent. The single-use state and the nonce cookie set at the start, which only a
    // signed-in owner can reach, authenticate the callback instead.
    if (path.startsWith("/oauth/callback/") && request.method === "GET") return handleOAuthCallback(request, env, path);

    if (mode === "password") {
      if (path === "/login") return handleLogin(request, env);
      if (path === "/logout" && request.method === "POST") {
        return redirect("/login", { "Set-Cookie": clearSessionCookie() });
      }
    }

    if (!(await isAuthenticated(env, request))) {
      if (path.startsWith("/api/")) return json({ error: "Unauthorized" }, 401);
      if (mode === "password") return redirect("/login");
      return html("<!doctype html><title>Forbidden</title><p>Forbidden</p>", 403);
    }

    if (path === "/api/data" && request.method === "GET") {
      const [providers, allocation] = await Promise.all([readAll(env), readAllocation(env)]);
      return json({ providers, allocation, generatedAt: new Date().toISOString(), authMode: mode });
    }
    if (path === "/api/refresh" && request.method === "POST") return handleRefresh(request, env);
    if (path === "/api/settings" && request.method === "GET") return json(await settingsList(env, url.origin));
    if (path === "/api/oauth/disconnect" && request.method === "POST")
      return handleDisconnect(request, env, url.origin);
    if (path.startsWith("/oauth/start/") && request.method === "GET") return handleOAuthStart(env, path, url.origin);
    if (path === "/api/settings" && request.method === "POST") return handleSettingsUpdate(request, env, ctx);
    if (path === "/api/allocation" && request.method === "GET") return json(await readAllocation(env));
    if (path === "/api/allocation" && request.method === "POST") return handleAllocationUpdate(request, env);
    if (path === "/api/subscriptions" && request.method === "GET") return json(await readSubscriptions(env));
    if (path === "/api/subscriptions" && request.method === "POST") return handleSubscriptionsUpdate(request, env);
    if (path.startsWith("/api/")) return json({ error: "Not found" }, 404);

    const asset = await env.ASSETS.fetch(request);
    return withHeaders(asset, { "Cache-Control": "no-store" });
  },

  async scheduled(controller, env, ctx): Promise<void> {
    // The cron runs every 10 minutes and refreshes the one provider that has waited longest,
    // if any is due. See dueProviders for the intervals and the reason for one per run.
    const [next] = await dueProviders(env, "cron");
    if (!next) return;
    ctx.waitUntil(
      refreshProvider(env, next).then((snap) => {
        console.log(
          JSON.stringify({ msg: "scheduled refresh", cron: controller.cron, provider: snap.id, status: snap.status }),
        );
      }),
    );
  },
} satisfies ExportedHandler<Env>;
