import { secretValue } from "../settings";
import type { CostRow, Provider, ProviderResult } from "../types";
import { fetchJson, isoMonth, money, startOfUtcMonth } from "../util";

/** Together AI billing usage: cost per day and product for the last 12 months (one call per month). */

interface UsagePage {
  data: Array<{
    date?: string;
    start_time?: string;
    line_items?: Array<{ cost?: string | number; product_name?: string; attributes?: { project_id?: string } }>;
  }>;
  next_cursor?: string | null;
}

export const togetherProvider: Provider = {
  id: "together",
  name: "Together AI",
  category: "ai",
  schedule: "frequent",
  setup: {
    secrets: ["TOGETHER_ORG_API_KEY"],
    hint: "Create an organization-scoped API key (a project key gets 403) and store it as a Worker secret.",
    docs: "https://docs.together.ai/reference/billing-usage",
  },
  notes: [
    "From Together AI's billing usage, by day. Current-month data can lag by up to an hour.",
    "Projects are Together project IDs (name them with PROJECT_ALIASES); usage without a project shows as Unassigned.",
  ],
  async fetchCosts(env, ctx): Promise<ProviderResult> {
    const headers = { Authorization: `Bearer ${secretValue(env, "TOGETHER_ORG_API_KEY")}` };
    const rows = new Map<string, CostRow>();
    let first = "";
    for (let m = 11; m >= 0; m--) {
      const month = isoMonth(startOfUtcMonth(ctx.now, -m));
      let after: string | null | undefined;
      for (let i = 0; i < 5; i++) {
        const url = new URL("https://api.together.ai/v1/org/billing/usage");
        url.searchParams.set("month", month);
        url.searchParams.set("granularity", "day");
        if (after) url.searchParams.set("after", after);
        const page = await fetchJson<UsagePage>(url.toString(), { headers }, "Together usage");
        for (const w of page.data ?? []) {
          const date = (w.date ?? w.start_time ?? "").slice(0, 10);
          if (!date) continue;
          for (const li of w.line_items ?? []) {
            const amount = typeof li.cost === "string" ? Number.parseFloat(li.cost) : Number(li.cost ?? 0);
            if (!Number.isFinite(amount) || !amount) continue;
            if (!first || date < first) first = date;
            const project = ctx.project(li.attributes?.project_id ?? "");
            const service = li.product_name || "Other";
            const key = `${date}|${project}|${service}`;
            const row = rows.get(key) ?? { date, project, service, gross: 0, net: 0 };
            row.gross += amount;
            row.net += amount;
            rows.set(key, row);
          }
        }
        after = page.next_cursor;
        if (!after) break;
      }
    }
    return {
      daily: [...rows.values()].map((r) => ({ ...r, gross: money(r.gross), net: money(r.net) })),
      dailyFrom: first || undefined,
    };
  },
};
