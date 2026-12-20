/**
 * Read-only MCP server (Streamable HTTP, stateless, JSON responses) so an AI assistant can
 * answer questions about the cached cost data. Off unless the MCP_TOKEN secret is set; every
 * request needs `Authorization: Bearer <MCP_TOKEN>`. The tools read the KV snapshots only:
 * they never call a provider, never change anything, and never return keys or settings.
 */

import { readAllocation } from "./allocation";
import { checkMcpToken } from "./auth";
import { readAll } from "./store";
import type { CostRow, ProviderSnapshot } from "./types";

const PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];
const MAX_FAILED = 8;
const FAILED_WINDOW_SECONDS = 15 * 60;
const MAX_ROWS = 500;

type Json = Record<string, unknown>;
interface RpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Json;
}

const INSTRUCTIONS =
  "Cloud Cost Manager: cached cloud and API costs per provider, project and service, in US dollars unless a " +
  "provider's notes say otherwise. 'gross' is before credits and refunds, 'net' is after. Data is refreshed every " +
  "3 hours (AWS and Azure every 12 hours); call list_providers to see how fresh it is. Shared-cost split rules " +
  "from the dashboard are not applied here: costs are shown as each provider reports them.";

const TOOLS = [
  {
    name: "list_providers",
    title: "List providers",
    description:
      "Lists every switched-on provider with its connection status, last refresh time, the dates its data covers, and notes on what the numbers include.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: "get_summary",
    title: "Month-to-date summary",
    description:
      "Month-to-date spend, run-rate forecast for the month and last month's total, overall and by provider and by project.",
    inputSchema: {
      type: "object",
      properties: {
        basis: { type: "string", enum: ["gross", "net"], description: "gross = before credits (default)" },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: "get_costs",
    title: "Costs for a date range",
    description:
      "Total cost between two dates (inclusive, YYYY-MM-DD, at most 400 days), grouped by up to two of provider, project, service, day and month, optionally filtered to one provider or project. Providers that bill by month (DigitalOcean, Linode) count only when grouping by month or with whole months in the range.",
    inputSchema: {
      type: "object",
      properties: {
        from: { type: "string", description: "First day, YYYY-MM-DD" },
        to: { type: "string", description: "Last day, YYYY-MM-DD" },
        group_by: {
          type: "array",
          items: { type: "string", enum: ["provider", "project", "service", "day", "month"] },
          maxItems: 2,
          description: 'Default ["provider"]',
        },
        provider: { type: "string", description: "Provider id or name to filter to" },
        project: { type: "string", description: "Project name to filter to (case-insensitive)" },
        basis: { type: "string", enum: ["gross", "net"] },
      },
      required: ["from", "to"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
];

function rpcResult(id: RpcRequest["id"], result: unknown) {
  return { jsonrpc: "2.0", id: id ?? null, result };
}
function rpcError(id: RpcRequest["id"], code: number, message: string) {
  return { jsonrpc: "2.0", id: id ?? null, error: { code, message } };
}
function toolText(data: unknown, isError = false) {
  return { content: [{ type: "text", text: JSON.stringify(data, null, 1) }], isError };
}

const round = (n: number) => Math.round(n * 100) / 100;
const isDay = (s: unknown): s is string => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s);
const withData = (p: ProviderSnapshot) =>
  (p.status === "ok" || p.status === "error") && (p.daily.length > 0 || (p.monthly ?? []).length > 0);

function monthEnd(month: string): string {
  const d = new Date(`${month}-01T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + 1);
  d.setUTCDate(0);
  return d.toISOString().slice(0, 10);
}

/** Rows between two days. Monthly rows count when their whole month is inside the range. */
function rowsIn(p: ProviderSnapshot, from: string, to: string, byMonth: boolean): CostRow[] {
  if (byMonth && p.monthly?.length) {
    return p.monthly.filter((r) => `${r.date}-01` >= from.slice(0, 7) + "-01" && r.date <= to.slice(0, 7));
  }
  if (p.monthlyOnly) return (p.monthly ?? []).filter((r) => `${r.date}-01` >= from && monthEnd(r.date) <= to);
  return p.daily.filter((r) => r.date >= from && r.date <= to);
}

function summary(providers: ProviderSnapshot[], basis: "gross" | "net", now: Date) {
  const today = now.toISOString().slice(0, 10);
  const month = today.slice(0, 7);
  const day = Number(today.slice(8, 10));
  const days = Number(monthEnd(month).slice(8, 10));
  const last = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1)).toISOString().slice(0, 7);
  const v = (r: CostRow) => r[basis];
  const byProvider: Json[] = [];
  const byProject = new Map<string, number>();
  let mtd = 0;
  let forecast = 0;
  let lastTotal = 0;
  for (const p of providers.filter(withData)) {
    const rows = p.monthlyOnly
      ? (p.monthly ?? []).filter((r) => r.date === month)
      : p.daily.filter((r) => r.date >= `${month}-01` && r.date <= today);
    const pm = rows.reduce((t, r) => t + v(r), 0);
    let pf: number;
    if (p.monthlyOnly) pf = (pm / day) * days;
    else {
      const done = rows.filter((r) => r.date < today).reduce((t, r) => t + v(r), 0);
      pf = day > 1 ? (done / (day - 1)) * days : pm;
    }
    const lastRows = p.monthly?.length
      ? p.monthly.filter((r) => r.date === last)
      : p.daily.filter((r) => r.date.startsWith(last));
    const pl = lastRows.reduce((t, r) => t + v(r), 0);
    mtd += pm;
    forecast += pf;
    lastTotal += pl;
    for (const r of rows) byProject.set(r.project, (byProject.get(r.project) ?? 0) + v(r));
    byProvider.push({ provider: p.name, month_to_date: round(pm), forecast: round(pf), last_month: round(pl) });
  }
  return {
    basis,
    month,
    as_of: today,
    month_to_date: round(mtd),
    forecast: round(forecast),
    last_month: { month: last, total: round(lastTotal) },
    by_provider: byProvider.sort((a, b) => (b.month_to_date as number) - (a.month_to_date as number)),
    by_project: [...byProject]
      .map(([project, total]) => ({ project, month_to_date: round(total) }))
      .filter((x) => Math.abs(x.month_to_date) >= 0.01)
      .sort((a, b) => b.month_to_date - a.month_to_date),
  };
}

function costs(providers: ProviderSnapshot[], args: Json) {
  const { from, to } = args;
  if (!isDay(from) || !isDay(to) || from > to) return { error: "from and to must be YYYY-MM-DD, from before to" };
  const span = (Date.parse(to) - Date.parse(from)) / 86_400_000;
  if (span > 400) return { error: "The range can be at most 400 days" };
  const basis = args.basis === "net" ? "net" : "gross";
  const allowed = ["provider", "project", "service", "day", "month"];
  const groups = (Array.isArray(args.group_by) ? args.group_by : ["provider"])
    .filter((g): g is string => typeof g === "string" && allowed.includes(g))
    .slice(0, 2);
  const byMonth = groups.includes("month");
  const pf = typeof args.provider === "string" ? args.provider.toLowerCase() : null;
  const jf = typeof args.project === "string" ? args.project.toLowerCase() : null;
  const out = new Map<string, { key: Json; total: number }>();
  let total = 0;
  for (const p of providers.filter(withData)) {
    if (pf && p.id !== pf && p.name.toLowerCase() !== pf) continue;
    if (!byMonth && groups.includes("day") && p.monthlyOnly) continue;
    for (const r of rowsIn(p, from, to, byMonth)) {
      if (jf && r.project.toLowerCase() !== jf) continue;
      const key: Json = {};
      for (const g of groups) {
        key[g] =
          g === "provider" ? p.name : g === "day" ? r.date : g === "month" ? r.date.slice(0, 7) : r[g as "project"];
      }
      const k = JSON.stringify(key);
      const e = out.get(k) ?? { key, total: 0 };
      e.total += r[basis];
      out.set(k, e);
      total += r[basis];
    }
  }
  const rows = [...out.values()]
    .map((e) => ({ ...e.key, cost: round(e.total) }))
    .filter((r) => Math.abs(r.cost) >= 0.01)
    .sort((a, b) => b.cost - a.cost);
  return {
    basis,
    from,
    to,
    group_by: groups,
    total: round(total),
    rows: rows.slice(0, MAX_ROWS),
    truncated: rows.length > MAX_ROWS,
  };
}

async function callTool(env: Env, name: string, args: Json) {
  const providers = await readAll(env);
  if (name === "list_providers") {
    const rules = (await readAllocation(env)).rules.length;
    return toolText({
      providers: providers.map((p) => ({
        id: p.id,
        name: p.name,
        category: p.category,
        status: p.status,
        message: p.status === "error" ? p.message : undefined,
        last_refresh: p.status === "ok" || p.status === "error" ? p.fetchedAt : null,
        daily_from: p.dailyFrom ?? null,
        monthly_only: Boolean(p.monthlyOnly),
        notes: p.notes,
      })),
      shared_cost_rules_on_dashboard: rules,
    });
  }
  if (name === "get_summary") return toolText(summary(providers, args.basis === "net" ? "net" : "gross", new Date()));
  if (name === "get_costs") {
    const result = costs(providers, args);
    return toolText(result, "error" in result);
  }
  return null;
}

async function handleRpc(env: Env, msg: RpcRequest): Promise<Json | null> {
  if (!msg || msg.jsonrpc !== "2.0" || typeof msg.method !== "string") return rpcError(null, -32600, "Invalid request");
  const isNotification = msg.id === undefined;
  switch (msg.method) {
    case "initialize": {
      const asked = String(msg.params?.protocolVersion ?? "");
      return rpcResult(msg.id, {
        protocolVersion: PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "cloud-cost-manager", title: "Cloud Cost Manager", version: "1.0.0" },
        instructions: INSTRUCTIONS,
      });
    }
    case "ping":
      return rpcResult(msg.id, {});
    case "tools/list":
      return rpcResult(msg.id, { tools: TOOLS });
    case "tools/call": {
      const name = String(msg.params?.name ?? "");
      const args = (msg.params?.arguments ?? {}) as Json;
      const result = await callTool(env, name, args);
      return result ? rpcResult(msg.id, result) : rpcError(msg.id, -32602, `Unknown tool: ${name}`);
    }
    default:
      if (isNotification) return null;
      return rpcError(msg.id, -32601, `Method not found: ${msg.method}`);
  }
}

function json(body: unknown, status = 200, extra: Record<string, string> = {}): Response {
  return new Response(body === null ? null : JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...extra },
  });
}

export async function handleMcp(request: Request, env: Env): Promise<Response> {
  if (!(env as unknown as { MCP_TOKEN?: string }).MCP_TOKEN) return json({ error: "Not found" }, 404);
  // Browsers send Origin; MCP clients do not. A web page must never reach this endpoint.
  const origin = request.headers.get("Origin");
  if (origin && origin !== new URL(request.url).origin) return json({ error: "Forbidden" }, 403);

  const ip = request.headers.get("CF-Connecting-IP") ?? "unknown";
  const failKey = `mcpfail:${ip}`;
  if (Number((await env.CACHE.get(failKey)) ?? "0") >= MAX_FAILED) {
    return json({ error: "Too many failed attempts. Try again in 15 minutes." }, 429);
  }
  const auth = request.headers.get("Authorization") ?? "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
  if (!(await checkMcpToken(env, token))) {
    const n = Number((await env.CACHE.get(failKey)) ?? "0") + 1;
    await env.CACHE.put(failKey, String(n), { expirationTtl: FAILED_WINDOW_SECONDS });
    return json({ error: "Unauthorized" }, 401, { "WWW-Authenticate": 'Bearer realm="cloud-cost-manager"' });
  }

  if (request.method === "GET")
    return json({ error: "This server does not stream. Use POST." }, 405, { Allow: "POST" });
  if (request.method === "DELETE") return json(null, 405, { Allow: "POST" });
  if (request.method !== "POST") return json({ error: "Method not allowed" }, 405, { Allow: "POST" });
  if (Number(request.headers.get("Content-Length") ?? "0") > 64_000) return json({ error: "Too large" }, 413);

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return json(rpcError(null, -32700, "Parse error"), 400);
  }
  if (Array.isArray(body)) {
    if (body.length > 20) return json(rpcError(null, -32600, "Batch too large"), 400);
    const out = (await Promise.all(body.map((m) => handleRpc(env, m as RpcRequest)))).filter(Boolean);
    return out.length ? json(out) : json(null, 202);
  }
  const out = await handleRpc(env, body as RpcRequest);
  return out ? json(out) : json(null, 202);
}
