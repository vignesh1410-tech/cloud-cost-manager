import { secretValue } from "../settings";
import type { CostRow, Provider, ProviderResult } from "../types";
import { fetchJson, money } from "../util";

/**
 * OpenRouter: daily spend per model for the last 30 completed days from the activity
 * endpoint (needs a management key), plus the credit balance.
 */

interface Activity {
  data: Array<{ date: string; model?: string; usage?: number; byok_usage_inference?: number }>;
}
interface Credits {
  data: { total_credits?: number; total_usage?: number };
}

export const openrouterProvider: Provider = {
  id: "openrouter",
  name: "OpenRouter",
  category: "ai",
  schedule: "frequent",
  setup: {
    secrets: ["OPENROUTER_MANAGEMENT_KEY"],
    optional: ["OPENROUTER_PROJECT"],
    hint: "Create a management key in OpenRouter settings and store it as a Worker secret. A normal API key cannot read activity.",
    docs: "https://openrouter.ai/docs/api/api-reference/analytics/get-user-activity",
  },
  notes: [
    "OpenRouter keeps activity for the last 30 completed days only; older days are not available.",
    "The whole account counts as one project, named by OPENROUTER_PROJECT if set. Services are models.",
  ],
  async fetchCosts(env, ctx): Promise<ProviderResult> {
    const headers = { Authorization: `Bearer ${secretValue(env, "OPENROUTER_MANAGEMENT_KEY")}` };
    const [activity, credits] = await Promise.all([
      fetchJson<Activity>("https://openrouter.ai/api/v1/activity", { headers }, "OpenRouter activity"),
      fetchJson<Credits>("https://openrouter.ai/api/v1/credits", { headers }, "OpenRouter credits").catch(() => null),
    ]);
    const project = ctx.project(secretValue(env, "OPENROUTER_PROJECT") ?? "");
    const rows = new Map<string, CostRow>();
    let first = "";
    for (const a of activity.data ?? []) {
      const amount = Number(a.usage ?? 0);
      if (!amount) continue;
      const date = a.date.slice(0, 10);
      if (!first || date < first) first = date;
      const service = a.model ?? "Other";
      const key = `${date}|${service}`;
      const row = rows.get(key) ?? { date, project, service, gross: 0, net: 0 };
      row.gross += amount;
      row.net += amount;
      rows.set(key, row);
    }
    const c = credits?.data;
    return {
      daily: [...rows.values()].map((r) => ({ ...r, gross: money(r.gross), net: money(r.net) })),
      dailyFrom: first || undefined,
      extra:
        c && typeof c.total_credits === "number" && typeof c.total_usage === "number"
          ? { balanceUsd: money(c.total_credits - c.total_usage) }
          : undefined,
    };
  },
};
