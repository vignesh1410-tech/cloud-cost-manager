import { secretValue } from "../settings";
import type { CostRow, Provider, ProviderResult } from "../types";
import { addDays, fetchJson, intVar, isoDay, money, startOfUtcDay } from "../util";

/** Deepgram billing breakdown: dollars per day and line item, for every Deepgram project. */

interface Projects {
  projects: Array<{ project_id: string; name?: string }>;
}
interface Breakdown {
  results: Array<{ dollars?: number; grouping?: { start?: string; line_item?: string | null } }>;
}

export const deepgramProvider: Provider = {
  id: "deepgram",
  name: "Deepgram",
  category: "ai",
  schedule: "frequent",
  setup: {
    secrets: ["DEEPGRAM_API_KEY"],
    hint: "Create an API key with the Owner or Admin role (billing access) and store it as a Worker secret.",
    docs: "https://developers.deepgram.com/reference/manage/billing/breakdown/get",
  },
  notes: ["From Deepgram's billing breakdown, by day. Projects are Deepgram projects; services are line items."],
  async fetchCosts(env, ctx): Promise<ProviderResult> {
    const headers = { Authorization: `Token ${secretValue(env, "DEEPGRAM_API_KEY")}` };
    const { projects } = await fetchJson<Projects>(
      "https://api.deepgram.com/v1/projects",
      { headers },
      "Deepgram projects",
    );
    const today = startOfUtcDay(ctx.now);
    const from = isoDay(addDays(today, -intVar(env.HISTORY_DAYS, 365)));
    const rows = new Map<string, CostRow>();
    for (const p of projects.slice(0, 20)) {
      const res = await fetchJson<Breakdown>(
        `https://api.deepgram.com/v1/projects/${encodeURIComponent(p.project_id)}/billing/breakdown?start=${from}&end=${isoDay(today)}&grouping=line_item`,
        { headers },
        "Deepgram billing",
      );
      const project = ctx.project(p.name ?? p.project_id);
      for (const r of res.results ?? []) {
        const amount = Number(r.dollars ?? 0);
        if (!amount || !r.grouping?.start) continue;
        const date = r.grouping.start.slice(0, 10);
        const service = r.grouping.line_item || "Other";
        const key = `${date}|${project}|${service}`;
        const row = rows.get(key) ?? { date, project, service, gross: 0, net: 0 };
        row.gross += amount;
        row.net += amount;
        rows.set(key, row);
      }
    }
    return {
      daily: [...rows.values()].map((r) => ({ ...r, gross: money(r.gross), net: money(r.net) })),
      dailyFrom: from,
    };
  },
};
