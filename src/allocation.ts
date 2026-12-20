/**
 * Shared-cost rules. A rule takes the cost of one "source" project (for example Unassigned,
 * or a shared database) and splits it across other projects, either by fixed percentages or in
 * proportion to each project's own spend. The rules are stored in KV and applied in the browser,
 * so the stored provider data never changes and a rule can be undone at any time.
 */

const KEY = "settings:allocation";
const MAX_RULES = 20;
const MAX_TARGETS = 20;
const MAX_NAME = 100;

export interface AllocationRule {
  /** Project whose cost is split, as shown on the dashboard (for example "Unassigned"). */
  source: string;
  /** Provider id, or "*" for every provider. */
  provider: string;
  method: "proportional" | "fixed";
  /** For "fixed": project name to percent. The percents add up to 100. */
  shares?: Record<string, number>;
}

export interface Allocation {
  rules: AllocationRule[];
  updatedAt?: string;
}

export async function readAllocation(env: Env): Promise<Allocation> {
  const a = await env.CACHE.get<Allocation>(KEY, "json");
  return { rules: Array.isArray(a?.rules) ? a.rules : [], updatedAt: a?.updatedAt };
}

function cleanName(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const s = v.trim();
  return s.length > 0 && s.length <= MAX_NAME ? s : null;
}

/** Checks and normalises rules from the browser. Returns an error message for bad input. */
export function validateRules(input: unknown, providerIds: string[]): AllocationRule[] | string {
  if (!Array.isArray(input)) return "rules must be a list";
  if (input.length > MAX_RULES) return `at most ${MAX_RULES} rules`;
  const out: AllocationRule[] = [];
  const seen = new Set<string>();
  for (const [i, raw] of input.entries()) {
    const n = i + 1;
    if (!raw || typeof raw !== "object") return `rule ${n} is not an object`;
    const r = raw as Record<string, unknown>;
    const source = cleanName(r.source);
    if (!source) return `rule ${n}: choose the project to split`;
    const provider =
      r.provider === "*" ? "*" : typeof r.provider === "string" && providerIds.includes(r.provider) ? r.provider : null;
    if (!provider) return `rule ${n}: unknown provider`;
    const key = `${provider}|${source.toLowerCase()}`;
    if (seen.has(key)) return `rule ${n}: ${source} already has a rule for this provider`;
    seen.add(key);
    if (r.method === "proportional") {
      out.push({ source, provider, method: "proportional" });
      continue;
    }
    if (r.method !== "fixed") return `rule ${n}: unknown method`;
    if (!r.shares || typeof r.shares !== "object") return `rule ${n}: add at least one project`;
    const entries = Object.entries(r.shares as Record<string, unknown>);
    if (!entries.length || entries.length > MAX_TARGETS) return `rule ${n}: add 1 to ${MAX_TARGETS} projects`;
    const shares: Record<string, number> = {};
    let total = 0;
    for (const [name, pct] of entries) {
      const target = cleanName(name);
      if (!target) return `rule ${n}: a project name is empty or too long`;
      if (target.toLowerCase() === source.toLowerCase()) return `rule ${n}: ${source} cannot receive its own cost`;
      if (typeof pct !== "number" || !Number.isFinite(pct) || pct <= 0 || pct > 100) {
        return `rule ${n}: each percent must be more than 0 and at most 100`;
      }
      shares[target] = Math.round(pct * 100) / 100;
      total += shares[target]!;
    }
    if (Math.abs(total - 100) > 0.01) return `rule ${n}: the percents add up to ${total}, not 100`;
    out.push({ source, provider, method: "fixed", shares });
  }
  return out;
}

export async function writeAllocation(env: Env, rules: AllocationRule[]): Promise<Allocation> {
  const next: Allocation = { rules, updatedAt: new Date().toISOString() };
  await env.CACHE.put(KEY, JSON.stringify(next));
  return next;
}
