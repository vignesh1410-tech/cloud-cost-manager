/**
 * Authentication. Two modes, checked in this order; with neither configured every request
 * is refused (fail closed).
 *
 * 1. Cloudflare Access: set ACCESS_TEAM_DOMAIN (https://<team>.cloudflareaccess.com) and
 *    ACCESS_AUD (the Access application's AUD tag). The Worker verifies the Access JWT on
 *    every request, so the workers.dev URL cannot be reached around Access.
 * 2. Password: set DASHBOARD_PASSWORD and SESSION_SECRET. Sign-in sets an HMAC-signed,
 *    HttpOnly session cookie valid for 7 days. Rotating SESSION_SECRET signs everyone out.
 */

const COOKIE = "ccm_session";
const SESSION_SECONDS = 7 * 24 * 3600;
const LOGIN_WINDOW_SECONDS = 15 * 60;
const LOGIN_MAX_ATTEMPTS = 8;

export type AuthMode = "access" | "password" | "none";

export function authMode(env: Env): AuthMode {
  if (env.ACCESS_TEAM_DOMAIN && env.ACCESS_AUD) return "access";
  if (env.DASHBOARD_PASSWORD && env.SESSION_SECRET) return "password";
  return "none";
}

const enc = new TextEncoder();

function b64urlEncode(bytes: ArrayBuffer | Uint8Array): string {
  let s = "";
  for (const b of new Uint8Array(bytes)) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function b64urlDecode(s: string): Uint8Array {
  const pad = s.length % 4 === 0 ? "" : "=".repeat(4 - (s.length % 4));
  const raw = atob(s.replace(/-/g, "+").replace(/_/g, "/") + pad);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

async function hmac(secret: string, data: string): Promise<ArrayBuffer> {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
  ]);
  return crypto.subtle.sign("HMAC", key, enc.encode(data));
}

/** Constant-time comparison of two strings via their HMACs (equal length by construction). */
async function safeEqual(secret: string, a: string, b: string): Promise<boolean> {
  const [ha, hb] = await Promise.all([hmac(secret, a), hmac(secret, b)]);
  return crypto.subtle.timingSafeEqual(ha, hb);
}

function getCookie(request: Request, name: string): string | null {
  const header = request.headers.get("Cookie") ?? "";
  for (const part of header.split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return v.join("=");
  }
  return null;
}

// ---------- password sessions ----------

async function sign(env: Env, payload: string): Promise<string> {
  return b64urlEncode(await hmac(env.SESSION_SECRET!, `session:${payload}`));
}

export async function createSessionCookie(env: Env): Promise<string> {
  const exp = Math.floor(Date.now() / 1000) + SESSION_SECONDS;
  const nonce = b64urlEncode(crypto.getRandomValues(new Uint8Array(12)));
  const payload = `${exp}.${nonce}`;
  const value = `${payload}.${await sign(env, payload)}`;
  return `${COOKIE}=${value}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${SESSION_SECONDS}`;
}

export function clearSessionCookie(): string {
  return `${COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0`;
}

async function validSession(env: Env, request: Request): Promise<boolean> {
  const value = getCookie(request, COOKIE);
  if (!value) return false;
  const parts = value.split(".");
  if (parts.length !== 3) return false;
  const [exp, nonce, sig] = parts as [string, string, string];
  if (!/^\d+$/.test(exp) || Number(exp) < Date.now() / 1000) return false;
  const expected = await sign(env, `${exp}.${nonce}`);
  return safeEqual(env.SESSION_SECRET!, sig, expected);
}

export async function checkPassword(env: Env, candidate: string): Promise<boolean> {
  return safeEqual(env.SESSION_SECRET!, candidate, env.DASHBOARD_PASSWORD!);
}

/** Checks an MCP bearer token against the MCP_TOKEN secret in constant time. */
export async function checkMcpToken(env: Env, candidate: string): Promise<boolean> {
  const token = (env as unknown as { MCP_TOKEN?: string }).MCP_TOKEN;
  if (!token || candidate.length === 0 || candidate.length > 512) return false;
  return safeEqual(token, candidate, token);
}

/** Simple KV counter per client IP. Returns false when the IP is over the limit. */
export async function allowLoginAttempt(env: Env, request: Request): Promise<boolean> {
  const ip = request.headers.get("CF-Connecting-IP") ?? "unknown";
  const key = `login:${ip}`;
  const count = Number((await env.CACHE.get(key)) ?? "0");
  if (count >= LOGIN_MAX_ATTEMPTS) return false;
  await env.CACHE.put(key, String(count + 1), { expirationTtl: LOGIN_WINDOW_SECONDS });
  return true;
}

// ---------- Cloudflare Access ----------

interface Jwk extends JsonWebKey {
  kid: string;
}
let certCache: { at: number; keys: Jwk[] } | null = null;

async function accessKeys(teamDomain: string): Promise<Jwk[]> {
  if (certCache && Date.now() - certCache.at < 3600_000) return certCache.keys;
  const res = await fetch(`${teamDomain}/cdn-cgi/access/certs`);
  if (!res.ok) throw new Error(`Access certs HTTP ${res.status}`);
  const body = (await res.json()) as { keys: Jwk[] };
  certCache = { at: Date.now(), keys: body.keys };
  return body.keys;
}

async function validAccessJwt(env: Env, request: Request): Promise<boolean> {
  const token = request.headers.get("Cf-Access-Jwt-Assertion") ?? getCookie(request, "CF_Authorization");
  if (!token) return false;
  const [h, p, s] = token.split(".");
  if (!h || !p || !s) return false;
  try {
    const header = JSON.parse(new TextDecoder().decode(b64urlDecode(h))) as { kid?: string; alg?: string };
    const payload = JSON.parse(new TextDecoder().decode(b64urlDecode(p))) as {
      aud?: string | string[];
      exp?: number;
      iss?: string;
    };
    if (header.alg !== "RS256") return false;
    const team = env.ACCESS_TEAM_DOMAIN!.replace(/\/+$/, "");
    const jwk = (await accessKeys(team)).find((k) => k.kid === header.kid);
    if (!jwk) return false;
    const key = await crypto.subtle.importKey("jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, [
      "verify",
    ]);
    const ok = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, b64urlDecode(s), enc.encode(`${h}.${p}`));
    if (!ok) return false;
    const aud = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
    if (!aud.includes(env.ACCESS_AUD)) return false;
    if (!payload.exp || payload.exp < Date.now() / 1000) return false;
    if (payload.iss !== team) return false;
    return true;
  } catch {
    return false;
  }
}

export async function isAuthenticated(env: Env, request: Request): Promise<boolean> {
  switch (authMode(env)) {
    case "access":
      return validAccessJwt(env, request);
    case "password":
      return validSession(env, request);
    default:
      return false;
  }
}
