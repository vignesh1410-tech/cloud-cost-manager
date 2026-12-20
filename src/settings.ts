import type { Provider } from "./types";

/**
 * Per-provider on/off switches, stored in KV. A disabled provider is hidden from the
 * dashboard and skipped by every refresh, so it makes no API calls.
 * Every provider is on by default; a provider without its secrets makes no calls either.
 */

const KEY = "settings:providers";

export interface Settings {
  disabled: string[];
  updatedAt?: string;
}

export async function readSettings(env: Env): Promise<Settings> {
  const s = await env.CACHE.get<Settings>(KEY, "json");
  return { disabled: Array.isArray(s?.disabled) ? s.disabled : [], updatedAt: s?.updatedAt };
}

export async function setProviderEnabled(env: Env, id: string, enabled: boolean): Promise<Settings> {
  const current = await readSettings(env);
  const disabled = new Set(current.disabled);
  if (enabled) disabled.delete(id);
  else disabled.add(id);
  const next: Settings = { disabled: [...disabled].sort(), updatedAt: new Date().toISOString() };
  await env.CACHE.put(KEY, JSON.stringify(next));
  return next;
}

export function isEnabled(settings: Settings, p: Provider): boolean {
  return !settings.disabled.includes(p.id);
}

/** Reads a secret by name without exposing Env's shape to callers. */
export function secretValue(env: Env, name: string): string | undefined {
  const v = (env as unknown as Record<string, unknown>)[name];
  return typeof v === "string" && v.length > 0 ? v : undefined;
}

/** The provider's API key secrets are set (sign-in is checked separately, in store.ts). */
export function keyConfigured(env: Env, p: Provider): boolean {
  if (p.isConfigured) return p.isConfigured(env);
  return p.setup.secrets.every((s) => secretValue(env, s) !== undefined);
}
