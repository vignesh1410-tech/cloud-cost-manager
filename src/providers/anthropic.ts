import type { CostRow, Provider, ProviderResult } from "../types";
import { addDays, fetchJson, intVar, isoDay, money, startOfUtcDay } from "../util";

/**
 * Claude API cost through the Admin API's Usage and Cost Analytics endpoint
 * (GET /v1/organizations/analytics/cost). Needs an Admin API key (sk-ant-admin...).
 * Projects map to workspaces: the workspace name is the project name.
 */

const API = "https://api.anthropic.com";
const HEADERS_BASE = {
  "anthropic-version": "2026-10-21",
  "anthropic-beta": "analytics-usage-cost-2026-08-24",
  "user-agent": "cloud-cost-manager/1.0",
};
/** The analytics API has no data before this date. */
const EARLIEST = "2026-01-01";
const MAX_SPAN_DAYS = 31;

interface Workspace {
  id: string;
  name: string;
}
interface WorkspaceList {
  data: Workspace[];
  has_more: boolean;
  last_id?: string | null;
}
interface CostRowApi {
  starting_at: string;
  ending_at: string;
  group: { workspace_id: string | null; model: string | null };
  cost: { amount: string; list_amount: string; currency: string };
}
interface CostPage {
  data: CostRowApi[];
  has_more: boolean;
  next_page?: string | null;
  data_refreshed_at?: string | null;
}

async function listWorkspaces(key: string): Promise<Map<string, string>> {
  const names = new Map<string, string>();
  let afterId: string | undefined;
  for (let i = 0; i < 20; i++) {
    const url = new URL(`${API}/v1/organizations/workspaces`);
    url.searchParams.set("include_default", "true");
    url.searchParams.set("include_archived", "true");
    url.searchParams.set("limit", "100");
    if (afterId) url.searchParams.set("after_id", afterId);
    const page = await fetchJson<WorkspaceList>(
      url.toString(),
      { headers: { ...HEADERS_BASE, "x-api-key": key } },
      "Anthropic workspaces",
    );
    for (const w of page.data) names.set(w.id, w.name);
    if (!page.has_more || !page.last_id) break;
    afterId = page.last_id;
  }
  return names;
}

async function costWindow(key: string, start: string, end: string): Promise<{ rows: CostRowApi[]; refreshedAt?: string | null }> {
  const rows: CostRowApi[] = [];
  let page: string | undefined;
  let refreshedAt: string | null | undefined;
  for (let i = 0; i < 50; i++) {
    const url = new URL(`${API}/v1/organizations/analytics/cost`);
    url.searchParams.set("starting_at", `${start}T00:00:00Z`);
    url.searchParams.set("ending_at", `${end}T00:00:00Z`);
    url.searchParams.set("time_bucket_width", "1d");
    url.searchParams.append("group_by[]", "workspace_id");
    url.searchParams.append("group_by[]", "model");
    url.searchParams.set("order_by", "time");
    url.searchParams.set("order", "asc");
    url.searchParams.set("limit", "1000");
    if (page) url.searchParams.set("page", page);
    const res = await fetchJson<CostPage>(
      url.toString(),
      { headers: { ...HEADERS_BASE, "x-api-key": key } },
      "Anthropic cost",
    );
    rows.push(...res.data);
    refreshedAt = res.data_refreshed_at ?? refreshedAt;
    if (!res.has_more || !res.next_page) break;
    page = res.next_page;
  }
  return { rows, refreshedAt };
}

export const anthropicProvider: Provider = {
  id: "anthropic",
  name: "Claude API",
  schedule: "frequent",
  setup: {
    secrets: ["ANTHROPIC_ADMIN_KEY"],
    hint: "Create an Admin API key (sk-ant-admin…) in Claude Console, Settings, Admin keys, and store it as a Worker secret.",
    docs: "https://platform.claude.com/docs/en/manage-claude/usage-cost-analytics-api",
  },
  notes: [
    "Projects are Claude Console workspaces. Name each workspace after its project.",
    "Amounts are after discounts and before any prepaid credits are applied.",
    "Anthropic refreshes cost data within about 4 hours, sometimes up to 24.",
  ],
  isConfigured(env) {
    return Boolean(env.ANTHROPIC_ADMIN_KEY);
  },
  async fetchCosts(env, ctx): Promise<ProviderResult> {
    const key = env.ANTHROPIC_ADMIN_KEY!;
    const names = await listWorkspaces(key);
    const today = startOfUtcDay(ctx.now);
    const end = addDays(today, 1);
    const historyDays = Math.min(intVar(env.HISTORY_DAYS, 365), 364);
    let from = addDays(today, -historyDays);
    if (isoDay(from) < EARLIEST) from = new Date(`${EARLIEST}T00:00:00Z`);

    const windows: Array<[string, string]> = [];
    for (let s = from; s < end; s = addDays(s, MAX_SPAN_DAYS)) {
      const e = addDays(s, MAX_SPAN_DAYS) < end ? addDays(s, MAX_SPAN_DAYS) : end;
      windows.push([isoDay(s), isoDay(e)]);
    }

    const merged = new Map<string, CostRow>();
    let refreshedAt: string | null | undefined;
    // Sequential to stay well under the Admin API rate limit.
    for (const [s, e] of windows) {
      const res = await costWindow(key, s, e);
      refreshedAt = res.refreshedAt ?? refreshedAt;
      for (const r of res.rows) {
        const amount = Number.parseFloat(r.cost.amount) / 100; // cents -> dollars
        if (!Number.isFinite(amount) || amount === 0) continue;
        const date = r.starting_at.slice(0, 10);
        const wsName = r.group.workspace_id ? names.get(r.group.workspace_id) ?? r.group.workspace_id : "";
        const project = ctx.project(wsName === "Default" ? "" : wsName);
        const service = r.group.model ?? "Other (tools, code execution)";
        const k = `${date}|${project}|${service}`;
        const row = merged.get(k) ?? { date, project, service, gross: 0, net: 0 };
        row.gross += amount;
        row.net += amount;
        merged.set(k, row);
      }
    }

    return {
      daily: [...merged.values()].map((r) => ({ ...r, gross: money(r.gross), net: money(r.net) })),
      dailyFrom: isoDay(from),
      extra: refreshedAt ? { dataRefreshedAt: refreshedAt } : undefined,
    };
  },
};
