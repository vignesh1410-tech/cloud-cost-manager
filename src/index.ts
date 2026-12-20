import {
  allowLoginAttempt,
  authMode,
  checkPassword,
  clearSessionCookie,
  createSessionCookie,
  isAuthenticated,
} from "./auth";
import { loginPage, setupPage } from "./pages";
import { PROVIDERS } from "./providers";
import { isConfigured, isEnabled, readSettings, secretValue, setProviderEnabled } from "./settings";
import { readAll, readSnapshot, refreshProvider, refreshWhere } from "./store";

/** Files that carry no cost data and are needed by the sign-in page. */
const PUBLIC_ASSETS = new Set(["/styles.css", "/theme.js", "/favicon.svg"]);
/** Manual refresh is limited to one every 5 minutes. */
const REFRESH_COOLDOWN_SECONDS = 300;
/** AWS is refreshed by a manual refresh only when its data is older than this (each call costs money). */
const AWS_MANUAL_MIN_AGE_MS = 11 * 3600_000;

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

async function handleRefresh(request: Request, env: Env): Promise<Response> {
  // Custom header: a cross-site form cannot set it, so this blocks CSRF.
  if (request.headers.get("X-Requested-With") !== "ccm") return json({ error: "Bad request" }, 400);
  const last = Number((await env.CACHE.get("refresh:last")) ?? "0");
  const now = Date.now();
  if (now - last < REFRESH_COOLDOWN_SECONDS * 1000) {
    return json({ error: "Refreshed less than 5 minutes ago.", retryAfter: REFRESH_COOLDOWN_SECONDS }, 429);
  }
  await env.CACHE.put("refresh:last", String(now), { expirationTtl: REFRESH_COOLDOWN_SECONDS });

  const aws = PROVIDERS.find((p) => p.id === "aws");
  const awsSnap = aws ? await readSnapshot(env, aws) : null;
  const awsStale =
    !awsSnap || awsSnap.status !== "ok" || now - new Date(awsSnap.fetchedAt).getTime() > AWS_MANUAL_MIN_AGE_MS;

  await refreshWhere(env, (p) => p.schedule === "frequent" || (p.schedule === "aws" && awsStale));
  return json({ providers: await readAll(env), generatedAt: new Date().toISOString() });
}

async function settingsList(env: Env) {
  const settings = await readSettings(env);
  const providers = await Promise.all(
    PROVIDERS.map(async (p) => {
      const configured = isConfigured(env, p);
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
      };
    }),
  );
  return { providers, updatedAt: settings.updatedAt, authMode: authMode(env) };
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
  if (body.enabled && p.schedule === "frequent" && isConfigured(env, p) && !(await readSnapshot(env, p))) {
    ctx.waitUntil(refreshProvider(env, p).then(() => undefined));
  }
  return json(await settingsList(env));
}

export default {
  async fetch(request, env, ctx): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;

    if (PUBLIC_ASSETS.has(path)) return withHeaders(await env.ASSETS.fetch(request));

    const mode = authMode(env);
    if (mode === "none") return html(setupPage(), 503);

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
      return json({ providers: await readAll(env), generatedAt: new Date().toISOString(), authMode: mode });
    }
    if (path === "/api/refresh" && request.method === "POST") return handleRefresh(request, env);
    if (path === "/api/settings" && request.method === "GET") return json(await settingsList(env));
    if (path === "/api/settings" && request.method === "POST") return handleSettingsUpdate(request, env, ctx);
    if (path.startsWith("/api/")) return json({ error: "Not found" }, 404);

    const asset = await env.ASSETS.fetch(request);
    return withHeaders(asset, { "Cache-Control": "no-store" });
  },

  async scheduled(controller, env, ctx): Promise<void> {
    const awsRun = controller.cron === env.AWS_CRON;
    // Bootstrap: a paid provider that has never been fetched (new deploy or new secrets)
    // also runs on the frequent cron once, so the dashboard does not wait up to 12 hours.
    const settings = await readSettings(env);
    const neverFetched = new Set<string>();
    if (!awsRun) {
      const paid = PROVIDERS.filter((x) => x.schedule === "aws" && isEnabled(settings, x) && isConfigured(env, x));
      for (const p of paid) {
        const snap = await readSnapshot(env, p);
        if (!snap || snap.status === "not_connected") neverFetched.add(p.id);
      }
    }
    ctx.waitUntil(
      refreshWhere(
        env,
        (p) => (awsRun ? p.schedule === "aws" : p.schedule === "frequent" || neverFetched.has(p.id)),
        settings,
      ).then((snaps) => {
        console.log(
          JSON.stringify({
            msg: "scheduled refresh",
            cron: controller.cron,
            result: snaps.map((s) => [s.id, s.status]),
          }),
        );
      }),
    );
  },
} satisfies ExportedHandler<Env>;
