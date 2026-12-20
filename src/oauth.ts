import { secretValue } from "./settings";

/**
 * "Sign in with <provider>": OAuth 2.0 authorization code flow with PKCE, for the providers
 * whose billing APIs accept user sign-in. The owner registers one OAuth app per provider and
 * stores its client ID and secret as Worker secrets; signing in then stores a refresh token,
 * encrypted with a key derived from SESSION_SECRET, in KV. Providers use it when no API key
 * is set. Nothing here is sent to the browser except whether a provider is signed in and a
 * display label (an account name or a subscription name).
 */

export type OAuthGroup = "github" | "azure" | "google" | "digitalocean" | "linode";

export interface OAuthRecord {
  accessToken: string;
  refreshToken?: string;
  /** Epoch ms when the access token expires; absent when the provider does not say. */
  expiresAt?: number;
  scope?: string;
  /** What the dashboard shows next to "Signed in": a login, an email or a subscription name. */
  label?: string;
  /** Provider-specific values found at sign-in (GitHub login, Azure subscription, BigQuery table). */
  meta?: Record<string, string>;
  connectedAt: string;
}

interface OAuthSpec {
  name: string;
  /** Worker secrets holding the OAuth app's client ID and secret. */
  clientIdSecret: string;
  clientSecretSecret: string;
  authorizeUrl(env: Env): string;
  tokenUrl(env: Env): string;
  revokeUrl?: string;
  scope?: string;
  /** Send the scope again when refreshing (Microsoft needs it; others take the original grant). */
  refreshScope?: boolean;
  /** Extra authorize parameters. */
  params?: Record<string, string>;
  /** Secrets needed besides the client ID and secret. */
  requires?: string[];
  /** Looks up what the providers need (an account name, a subscription, a table) after sign-in. */
  describe?(env: Env, token: string): Promise<{ label?: string; meta?: Record<string, string> }>;
  /** Where the owner registers the app, for the Guide. */
  registerUrl: string;
}

const UA = { "User-Agent": "cloud-cost-manager" };

async function getJson<T>(url: string, token: string, what: string, headers: Record<string, string> = {}): Promise<T> {
  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${token}`, Accept: "application/json", ...UA, ...headers },
  });
  if (!res.ok) throw new Error(`${what}: HTTP ${res.status}`);
  return (await res.json()) as T;
}

export const OAUTH: Record<OAuthGroup, OAuthSpec> = {
  github: {
    name: "GitHub",
    clientIdSecret: "GITHUB_OAUTH_CLIENT_ID",
    clientSecretSecret: "GITHUB_OAUTH_CLIENT_SECRET",
    authorizeUrl: () => "https://github.com/login/oauth/authorize",
    tokenUrl: () => "https://github.com/login/oauth/access_token",
    registerUrl: "https://github.com/settings/apps/new",
    async describe(_env, token) {
      const me = await getJson<{ login: string }>("https://api.github.com/user", token, "GitHub user", {
        Accept: "application/vnd.github+json",
      });
      return { label: me.login, meta: { login: me.login } };
    },
  },
  azure: {
    name: "Microsoft",
    clientIdSecret: "AZURE_OAUTH_CLIENT_ID",
    clientSecretSecret: "AZURE_OAUTH_CLIENT_SECRET",
    requires: ["AZURE_TENANT_ID"],
    authorizeUrl: (env) =>
      `https://login.microsoftonline.com/${encodeURIComponent(secretValue(env, "AZURE_TENANT_ID")!)}/oauth2/v2.0/authorize`,
    tokenUrl: (env) =>
      `https://login.microsoftonline.com/${encodeURIComponent(secretValue(env, "AZURE_TENANT_ID")!)}/oauth2/v2.0/token`,
    scope: "https://management.azure.com/user_impersonation offline_access",
    refreshScope: true,
    registerUrl: "https://portal.azure.com/#view/Microsoft_AAD_RegisteredApps/ApplicationsListBlade",
    async describe(env, token) {
      const list = await getJson<{ value: Array<{ subscriptionId: string; displayName: string; state: string }> }>(
        "https://management.azure.com/subscriptions?api-version=2022-12-01",
        token,
        "Azure subscriptions",
      );
      const wanted = secretValue(env, "AZURE_SUBSCRIPTION_ID");
      const sub =
        list.value.find((s) => s.subscriptionId === wanted) ??
        list.value.find((s) => s.state === "Enabled") ??
        list.value[0];
      if (!sub) throw new Error("This Microsoft account can see no Azure subscription");
      return { label: sub.displayName, meta: { subscriptionId: sub.subscriptionId } };
    },
  },
  google: {
    name: "Google",
    clientIdSecret: "GOOGLE_OAUTH_CLIENT_ID",
    clientSecretSecret: "GOOGLE_OAUTH_CLIENT_SECRET",
    authorizeUrl: () => "https://accounts.google.com/o/oauth2/v2/auth",
    tokenUrl: () => "https://oauth2.googleapis.com/token",
    revokeUrl: "https://oauth2.googleapis.com/revoke",
    scope: "https://www.googleapis.com/auth/bigquery.readonly",
    params: { access_type: "offline", prompt: "consent", include_granted_scopes: "false" },
    registerUrl: "https://console.cloud.google.com/apis/credentials",
    async describe(env, token) {
      const set = secretValue(env, "GCP_BILLING_TABLE");
      const table = set ?? (await findBillingTable(token));
      if (!table) throw new Error("No Cloud Billing export table found in BigQuery. Turn on the export first.");
      return { label: table, meta: { table } };
    },
  },
  digitalocean: {
    name: "DigitalOcean",
    clientIdSecret: "DIGITALOCEAN_OAUTH_CLIENT_ID",
    clientSecretSecret: "DIGITALOCEAN_OAUTH_CLIENT_SECRET",
    authorizeUrl: () => "https://cloud.digitalocean.com/v1/oauth/authorize",
    tokenUrl: () => "https://cloud.digitalocean.com/v1/oauth/token",
    revokeUrl: "https://cloud.digitalocean.com/v1/oauth/revoke",
    // Billing only: balance, billing history and invoices. No access to droplets or other resources.
    scope: "billing:read",
    registerUrl: "https://cloud.digitalocean.com/account/api/applications",
  },
  linode: {
    name: "Akamai Cloud (Linode)",
    clientIdSecret: "LINODE_OAUTH_CLIENT_ID",
    clientSecretSecret: "LINODE_OAUTH_CLIENT_SECRET",
    authorizeUrl: () => "https://login.linode.com/oauth/authorize",
    tokenUrl: () => "https://login.linode.com/oauth/token",
    scope: "account:read_only",
    registerUrl: "https://cloud.linode.com/profile/clients",
    async describe(_env, token) {
      const a = await getJson<{ email?: string; company?: string }>(
        "https://api.linode.com/v4/account",
        token,
        "Linode account",
      );
      return { label: a.company || a.email };
    },
  },
};

export function isOAuthGroup(id: string): id is OAuthGroup {
  return Object.hasOwn(OAUTH, id);
}

/** The OAuth app's secrets (and any other secret it needs) are set, so "Sign in" can be offered. */
export function oauthAvailable(env: Env, group: OAuthGroup): boolean {
  const s = OAUTH[group];
  return [s.clientIdSecret, s.clientSecretSecret, ...(s.requires ?? [])].every((n) => secretValue(env, n));
}

export function redirectUri(origin: string, group: OAuthGroup): string {
  return `${origin}/oauth/callback/${group}`;
}

// ---------- encrypted storage ----------

const enc = new TextEncoder();
const dec = new TextDecoder();
const TOKEN_KEY = (g: OAuthGroup) => `oauth:token:${g}`;
const STATE_KEY = (s: string) => `oauth:state:${s}`;

function b64url(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function unb64url(s: string): Uint8Array {
  const raw = atob(s.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (s.length % 4)) % 4));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

function randomToken(bytes = 32): string {
  return b64url(crypto.getRandomValues(new Uint8Array(bytes)));
}

async function aesKey(env: Env): Promise<CryptoKey> {
  const secret = secretValue(env, "SESSION_SECRET");
  if (!secret) throw new Error("SESSION_SECRET is needed to store sign-in tokens");
  const base = await crypto.subtle.importKey("raw", enc.encode(secret), "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: enc.encode("cloud-cost-manager"), info: enc.encode("oauth-tokens-v1") },
    base,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

async function seal(env: Env, group: OAuthGroup, data: unknown): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: enc.encode(group) },
    await aesKey(env),
    enc.encode(JSON.stringify(data)),
  );
  return `v1.${b64url(iv)}.${b64url(new Uint8Array(ct))}`;
}

async function unseal<T>(env: Env, group: OAuthGroup, sealed: string): Promise<T | null> {
  const [v, iv, ct] = sealed.split(".");
  if (v !== "v1" || !iv || !ct) return null;
  try {
    const pt = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: unb64url(iv), additionalData: enc.encode(group) },
      await aesKey(env),
      unb64url(ct),
    );
    return JSON.parse(dec.decode(pt)) as T;
  } catch {
    // SESSION_SECRET changed: the stored sign-in can no longer be read and must be repeated.
    return null;
  }
}

export async function readOAuth(env: Env, group: OAuthGroup): Promise<OAuthRecord | null> {
  const sealed = await env.CACHE.get(TOKEN_KEY(group));
  return sealed ? unseal<OAuthRecord>(env, group, sealed) : null;
}

async function writeOAuth(env: Env, group: OAuthGroup, rec: OAuthRecord): Promise<void> {
  await env.CACHE.put(TOKEN_KEY(group), await seal(env, group, rec));
}

/** Which groups have a stored sign-in. Reads KV only for groups whose OAuth app is set up. */
export async function connectedGroups(env: Env): Promise<Set<OAuthGroup>> {
  const groups = (Object.keys(OAUTH) as OAuthGroup[]).filter((g) => oauthAvailable(env, g));
  const found = await Promise.all(groups.map(async (g) => ((await env.CACHE.get(TOKEN_KEY(g))) ? g : null)));
  return new Set(found.filter((g): g is OAuthGroup => g !== null));
}

// ---------- token endpoint ----------

interface TokenResponse {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number | string;
  scope?: string;
  error?: string;
  error_description?: string;
}

async function tokenRequest(env: Env, group: OAuthGroup, params: Record<string, string>): Promise<TokenResponse> {
  const s = OAUTH[group];
  const body = new URLSearchParams({
    ...params,
    client_id: secretValue(env, s.clientIdSecret)!,
    client_secret: secretValue(env, s.clientSecretSecret)!,
  });
  const res = await fetch(s.tokenUrl(env), {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json", ...UA },
    body,
  });
  const text = await res.text();
  let data: TokenResponse = {};
  try {
    data = JSON.parse(text) as TokenResponse;
  } catch {
    /* keep empty */
  }
  if (!res.ok || data.error || !data.access_token) {
    // Never include tokens in the message; the error code and description only.
    const why = data.error
      ? `${data.error}${data.error_description ? `: ${data.error_description}` : ""}`
      : `HTTP ${res.status}`;
    throw new Error(`${s.name} sign-in: ${why.slice(0, 200)}`);
  }
  return data;
}

function expiry(r: TokenResponse): number | undefined {
  const n = Number(r.expires_in);
  return Number.isFinite(n) && n > 0 ? Date.now() + n * 1000 : undefined;
}

/**
 * A valid access token for the group, refreshed when it expires within five minutes.
 * Throws when nobody has signed in or the sign-in was revoked.
 */
export async function oauthAccess(env: Env, group: OAuthGroup): Promise<OAuthRecord> {
  const rec = await readOAuth(env, group);
  if (!rec) throw new Error(`Not signed in with ${OAUTH[group].name}`);
  if (!rec.expiresAt || rec.expiresAt - Date.now() > 5 * 60_000) return rec;
  if (!rec.refreshToken) throw new Error(`${OAUTH[group].name} sign-in expired. Sign in again in Settings.`);
  const s = OAUTH[group];
  const r = await tokenRequest(env, group, {
    grant_type: "refresh_token",
    refresh_token: rec.refreshToken,
    ...(s.refreshScope && s.scope ? { scope: s.scope } : {}),
  });
  const next: OAuthRecord = {
    ...rec,
    accessToken: r.access_token!,
    // Some providers issue a new refresh token on every refresh and retire the old one.
    refreshToken: r.refresh_token ?? rec.refreshToken,
    expiresAt: expiry(r),
    scope: r.scope ?? rec.scope,
  };
  await writeOAuth(env, group, next);
  return next;
}

// ---------- the flow ----------

interface PendingState {
  group: OAuthGroup;
  verifier: string;
  /** SHA-256 of the browser nonce cookie, so the callback must come back to the same browser. */
  nonceHash: string;
  redirectUri: string;
}

const NONCE_COOKIE = "ccm_oauth";

async function sha256(s: string): Promise<string> {
  return b64url(new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(s))));
}

/** Starts sign-in: returns the provider's authorize URL and a short-lived nonce cookie. */
export async function startOAuth(
  env: Env,
  group: OAuthGroup,
  origin: string,
): Promise<{ location: string; cookie: string }> {
  const s = OAUTH[group];
  const state = randomToken();
  const verifier = randomToken(48);
  const nonce = randomToken();
  const uri = redirectUri(origin, group);
  const pending: PendingState = { group, verifier, nonceHash: await sha256(nonce), redirectUri: uri };
  await env.CACHE.put(STATE_KEY(state), JSON.stringify(pending), { expirationTtl: 600 });
  const url = new URL(s.authorizeUrl(env));
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", secretValue(env, s.clientIdSecret)!);
  url.searchParams.set("redirect_uri", uri);
  url.searchParams.set("state", state);
  url.searchParams.set("code_challenge", await sha256(verifier));
  url.searchParams.set("code_challenge_method", "S256");
  if (s.scope) url.searchParams.set("scope", s.scope);
  for (const [k, v] of Object.entries(s.params ?? {})) url.searchParams.set(k, v);
  // SameSite=Lax: the provider sends the browser back with a top-level GET, which carries it.
  const secure = origin.startsWith("https:") ? "; Secure" : "";
  const cookie = `${NONCE_COOKIE}=${nonce}; Path=/oauth/callback; HttpOnly; SameSite=Lax; Max-Age=600${secure}`;
  return { location: url.toString(), cookie };
}

export const clearNonceCookie = `${NONCE_COOKIE}=; Path=/oauth/callback; HttpOnly; SameSite=Lax; Max-Age=0`;

function readCookie(request: Request, name: string): string | undefined {
  for (const part of (request.headers.get("Cookie") ?? "").split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return v.join("=");
  }
  return undefined;
}

/**
 * Finishes sign-in. The state is single-use and expires after 10 minutes, and the nonce cookie
 * ties it to the browser that started it; only a signed-in owner can start one.
 */
export async function finishOAuth(env: Env, group: OAuthGroup, request: Request): Promise<OAuthRecord> {
  const url = new URL(request.url);
  const error = url.searchParams.get("error");
  if (error)
    throw new Error(error === "access_denied" ? "Sign-in was cancelled." : `Sign-in failed (${error.slice(0, 60)}).`);
  const state = url.searchParams.get("state") ?? "";
  const code = url.searchParams.get("code") ?? "";
  if (!/^[A-Za-z0-9_-]{20,100}$/.test(state) || !code || code.length > 2048)
    throw new Error("Invalid sign-in response.");
  const raw = await env.CACHE.get(STATE_KEY(state));
  if (!raw) throw new Error("This sign-in link expired. Start again from Settings.");
  await env.CACHE.delete(STATE_KEY(state));
  const pending = JSON.parse(raw) as PendingState;
  const nonce = readCookie(request, NONCE_COOKIE);
  if (pending.group !== group || !nonce || (await sha256(nonce)) !== pending.nonceHash) {
    throw new Error("This sign-in was started in another browser. Start again from Settings.");
  }
  const r = await tokenRequest(env, group, {
    grant_type: "authorization_code",
    code,
    redirect_uri: pending.redirectUri,
    code_verifier: pending.verifier,
  });
  const described = (await OAUTH[group].describe?.(env, r.access_token!)) ?? {};
  const rec: OAuthRecord = {
    accessToken: r.access_token!,
    refreshToken: r.refresh_token,
    expiresAt: expiry(r),
    scope: r.scope,
    label: described.label,
    meta: described.meta,
    connectedAt: new Date().toISOString(),
  };
  await writeOAuth(env, group, rec);
  return rec;
}

/** Signs out: revokes the token at the provider where it offers that, then deletes it here. */
export async function disconnectOAuth(env: Env, group: OAuthGroup): Promise<void> {
  const rec = await readOAuth(env, group);
  const s = OAUTH[group];
  if (rec && s.revokeUrl) {
    try {
      await fetch(s.revokeUrl, {
        method: "POST",
        // DigitalOcean wants the token as a bearer as well; Google ignores the header.
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          Authorization: `Bearer ${rec.accessToken}`,
          ...UA,
        },
        body: new URLSearchParams({
          token: rec.refreshToken ?? rec.accessToken,
          client_id: secretValue(env, s.clientIdSecret)!,
          client_secret: secretValue(env, s.clientSecretSecret)!,
        }),
      });
    } catch {
      /* best effort: the token is deleted here either way */
    }
  }
  await env.CACHE.delete(TOKEN_KEY(group));
}

// ---------- Google: find the billing export table ----------

async function findBillingTable(token: string): Promise<string | undefined> {
  const BQ = "https://bigquery.googleapis.com/bigquery/v2/projects";
  const projects = await getJson<{ projects?: Array<{ projectReference: { projectId: string } }> }>(
    `${BQ}?maxResults=50`,
    token,
    "BigQuery projects",
  );
  const found: string[] = [];
  // Bounded to 40 more requests, so sign-in stays under the Free plan's 50 per invocation.
  let budget = 40;
  for (const p of projects.projects ?? []) {
    if (budget-- <= 0) break;
    const pid = p.projectReference.projectId;
    const ds = await getJson<{ datasets?: Array<{ datasetReference: { datasetId: string } }> }>(
      `${BQ}/${encodeURIComponent(pid)}/datasets?maxResults=50`,
      token,
      "BigQuery datasets",
    ).catch(() => ({ datasets: [] }));
    for (const d of ds.datasets ?? []) {
      if (budget-- <= 0) break;
      const did = d.datasetReference.datasetId;
      const tables = await getJson<{ tables?: Array<{ tableReference: { tableId: string } }> }>(
        `${BQ}/${encodeURIComponent(pid)}/datasets/${encodeURIComponent(did)}/tables?maxResults=200`,
        token,
        "BigQuery tables",
      ).catch(() => ({ tables: [] }));
      for (const t of tables.tables ?? []) {
        const id = t.tableReference.tableId;
        if (/^gcp_billing_export_(resource_)?v1_[A-Za-z0-9_]+$/.test(id)) found.push(`${pid}.${did}.${id}`);
      }
    }
  }
  // The standard export is enough; prefer it over the detailed (resource) one, which is larger.
  return found.find((t) => !t.includes("_resource_")) ?? found[0];
}
