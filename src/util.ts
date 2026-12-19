/** Date and naming helpers shared by the providers. All dates are UTC. */

export const DAY_MS = 86_400_000;

export function isoDay(d: Date): string {
  return d.toISOString().slice(0, 10);
}

export function isoMonth(d: Date): string {
  return d.toISOString().slice(0, 7);
}

export function startOfUtcDay(d: Date): Date {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
}

export function addDays(d: Date, days: number): Date {
  return new Date(d.getTime() + days * DAY_MS);
}

export function startOfUtcMonth(d: Date, offsetMonths = 0): Date {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + offsetMonths, 1));
}

export function intVar(value: string | undefined, fallback: number): number {
  const n = Number.parseInt(value ?? "", 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

/** Normalised key used to match the same project across providers. */
export function projectKey(raw: string): string {
  return raw.toLowerCase().replace(/[^a-z0-9]/g, "");
}

/** "PenaltyPro" -> "Penalty Pro", "race-insight" -> "Race Insight". */
export function prettifyProject(raw: string): string {
  const spaced = raw
    .replace(/[_-]+/g, " ")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/\s+/g, " ")
    .trim();
  return spaced
    .split(" ")
    .map((w) => (w.length > 0 && w === w.toLowerCase() ? w[0]!.toUpperCase() + w.slice(1) : w))
    .join(" ");
}

export const UNASSIGNED = "Unassigned";

/**
 * Builds the project mapper. PROJECT_ALIASES (optional secret, JSON) maps raw keys from any
 * provider to one display name, for example {"penalty-pro-prod": "Penalty Pro"}.
 */
export function makeProjectMapper(aliasesJson: string | undefined): (raw: string | null | undefined) => string {
  const aliases = new Map<string, string>();
  if (aliasesJson) {
    try {
      const parsed = JSON.parse(aliasesJson) as Record<string, string>;
      for (const [k, v] of Object.entries(parsed)) aliases.set(projectKey(k), v);
    } catch {
      console.warn(JSON.stringify({ msg: "PROJECT_ALIASES is not valid JSON; ignoring it" }));
    }
  }
  return (raw) => {
    const value = (raw ?? "").trim();
    if (!value) return UNASSIGNED;
    const alias = aliases.get(projectKey(value));
    return alias ?? prettifyProject(value);
  };
}

/** Rounds money to 1/10,000 of a dollar to keep KV payloads small. */
export function money(n: number): number {
  return Math.round(n * 10_000) / 10_000;
}

/** Fetch with a clear error message that never includes credentials. */
export async function fetchJson<T>(url: string, init: RequestInit, label: string): Promise<T> {
  const res = await fetch(url, init);
  const text = await res.text();
  if (!res.ok) {
    let detail = text.slice(0, 300);
    try {
      const body = JSON.parse(text) as { error?: { message?: string } | string; message?: string; detail?: unknown };
      if (typeof body.error === "object" && body.error?.message) detail = body.error.message;
      else if (typeof body.error === "string") detail = body.error;
      else if (body.message) detail = body.message;
      else if (body.detail) detail = JSON.stringify(body.detail).slice(0, 300);
    } catch {
      /* keep raw text */
    }
    throw new Error(`${label}: HTTP ${res.status}: ${detail}`);
  }
  return JSON.parse(text) as T;
}
