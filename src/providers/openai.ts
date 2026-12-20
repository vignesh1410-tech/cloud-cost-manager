import { secretValue } from "../settings";
import type { CostRow, Provider, ProviderResult } from "../types";
import { addDays, fetchJson, intVar, money, startOfUtcDay } from "../util";

/**
 * OpenAI API cost from the Costs endpoint (GET /v1/organization/costs), which needs an
 * Admin API key. Projects are OpenAI projects: the project name is the project.
 */

const API = "https://api.openai.com/v1/organization";

interface CostsPage {
  data: Array<{
    start_time: number;
    end_time: number;
    results: Array<{
      amount?: { value?: number; currency?: string };
      line_item?: string | null;
      project_id?: string | null;
    }>;
  }>;
  has_more: boolean;
  next_page?: string | null;
}
interface ProjectsPage {
  data: Array<{ id: string; name: string }>;
  has_more: boolean;
  last_id?: string | null;
}

async function projectNames(headers: HeadersInit): Promise<Map<string, string>> {
  const names = new Map<string, string>();
  let after: string | undefined;
  for (let i = 0; i < 20; i++) {
    const url = new URL(`${API}/projects`);
    url.searchParams.set("limit", "100");
    url.searchParams.set("include_archived", "true");
    if (after) url.searchParams.set("after", after);
    const page = await fetchJson<ProjectsPage>(url.toString(), { headers }, "OpenAI projects");
    for (const p of page.data) names.set(p.id, p.name);
    if (!page.has_more || !page.last_id) break;
    after = page.last_id;
  }
  return names;
}

export const openaiProvider: Provider = {
  id: "openai",
  name: "OpenAI API",
  category: "ai",
  schedule: "frequent",
  setup: {
    secrets: ["OPENAI_ADMIN_KEY"],
    hint: "Create an Admin API key (Organization settings › Admin keys) and store it as a Worker secret. A project API key does not work.",
    docs: "https://developers.openai.com/api/reference/resources/organization/subresources/audit_logs/subresources/usage",
  },
  notes: [
    "Projects are OpenAI projects. Usage in the Default project shows under its name.",
    "Costs are in US dollars, by day, grouped by project and line item (model and token type).",
  ],
  async fetchCosts(env, ctx): Promise<ProviderResult> {
    const headers = {
      Authorization: `Bearer ${secretValue(env, "OPENAI_ADMIN_KEY")}`,
      "Content-Type": "application/json",
    };
    const names = await projectNames(headers);
    const today = startOfUtcDay(ctx.now);
    const from = addDays(today, -intVar(env.HISTORY_DAYS, 365));
    const rows = new Map<string, CostRow>();
    let page: string | undefined;
    for (let i = 0; i < 40; i++) {
      const url = new URL(`${API}/costs`);
      url.searchParams.set("start_time", String(Math.floor(from.getTime() / 1000)));
      url.searchParams.set("end_time", String(Math.floor(addDays(today, 1).getTime() / 1000)));
      url.searchParams.set("bucket_width", "1d");
      url.searchParams.append("group_by[]", "project_id");
      url.searchParams.append("group_by[]", "line_item");
      url.searchParams.set("limit", "180");
      if (page) url.searchParams.set("page", page);
      const res = await fetchJson<CostsPage>(url.toString(), { headers }, "OpenAI costs");
      for (const bucket of res.data) {
        const date = new Date(bucket.start_time * 1000).toISOString().slice(0, 10);
        for (const r of bucket.results) {
          const amount = Number(r.amount?.value ?? 0);
          if (!Number.isFinite(amount) || amount === 0) continue;
          const project = ctx.project(r.project_id ? (names.get(r.project_id) ?? r.project_id) : "");
          const service = r.line_item || "Other";
          const key = `${date}|${project}|${service}`;
          const row = rows.get(key) ?? { date, project, service, gross: 0, net: 0 };
          row.gross += amount;
          row.net += amount;
          rows.set(key, row);
        }
      }
      if (!res.has_more || !res.next_page) break;
      page = res.next_page;
    }
    return {
      daily: [...rows.values()].map((r) => ({ ...r, gross: money(r.gross), net: money(r.net) })),
      dailyFrom: from.toISOString().slice(0, 10),
    };
  },
};
