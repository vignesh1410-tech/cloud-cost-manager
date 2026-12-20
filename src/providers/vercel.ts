import { secretValue } from "../settings";
import type { CostRow, Provider, ProviderResult } from "../types";
import { addDays, isoDay, money, startOfUtcDay } from "../util";

/**
 * Vercel billing charges (FOCUS format, streamed as one JSON object per line).
 * A Vercel billing day starts at midnight in Los Angeles; each charge is filed under
 * that calendar day. Projects are Vercel projects (Tags.ProjectName).
 */

interface Charge {
  ChargePeriodStart?: string;
  BilledCost?: number | string;
  EffectiveCost?: number | string;
  ServiceName?: string;
  ChargeDescription?: string;
  BillingCurrency?: string;
  Tags?: Record<string, string>;
}

const num = (v: unknown) => {
  const n = typeof v === "string" ? Number.parseFloat(v) : Number(v ?? 0);
  return Number.isFinite(n) ? n : 0;
};

export const vercelProvider: Provider = {
  id: "vercel",
  name: "Vercel",
  category: "platform",
  schedule: "frequent",
  setup: {
    secrets: ["VERCEL_TOKEN", "VERCEL_TEAM_ID"],
    hint: "Create an access token for a team member with the Billing or Viewer role and store it with the team ID.",
    docs: "https://vercel.com/docs/rest-api/reference/endpoints/billing/list-focus-billing-charges",
  },
  notes: [
    "From Vercel's billing charges API (FOCUS format), by day. A Vercel billing day starts at midnight Los Angeles time.",
    "Projects are Vercel projects; team-wide charges show as Unassigned.",
    "Before credits is the billed cost; after credits is the effective cost.",
  ],
  async fetchCosts(env, ctx): Promise<ProviderResult> {
    const today = startOfUtcDay(ctx.now);
    // The API accepts at most one year per request; `to` is exclusive.
    const from = isoDay(addDays(today, -364));
    const url = new URL("https://api.vercel.com/v1/billing/charges");
    url.searchParams.set("teamId", secretValue(env, "VERCEL_TEAM_ID")!);
    url.searchParams.set("from", `${from}T00:00:00.000Z`);
    url.searchParams.set("to", `${isoDay(addDays(today, 1))}T00:00:00.000Z`);
    const res = await fetch(url, { headers: { Authorization: `Bearer ${secretValue(env, "VERCEL_TOKEN")}` } });
    const text = await res.text();
    if (!res.ok) throw new Error(`Vercel charges: HTTP ${res.status}: ${text.slice(0, 300)}`);

    const rows = new Map<string, CostRow>();
    const currencies = new Set<string>();
    for (const line of text.split("\n")) {
      if (!line.trim()) continue;
      const c = JSON.parse(line) as Charge;
      if (!c.ChargePeriodStart) continue;
      const gross = num(c.BilledCost);
      const net = c.EffectiveCost === undefined ? gross : num(c.EffectiveCost);
      if (!gross && !net) continue;
      if (c.BillingCurrency) currencies.add(c.BillingCurrency.toUpperCase());
      // 08:00Z (or 07:00Z) is midnight in Los Angeles; +12 h lands inside that calendar day.
      const date = isoDay(new Date(new Date(c.ChargePeriodStart).getTime() + 12 * 3600_000));
      const project = ctx.project(c.Tags?.ProjectName ?? c.Tags?.projectName ?? "");
      const service = c.ServiceName || c.ChargeDescription || "Other";
      const key = `${date}|${project}|${service}`;
      const row = rows.get(key) ?? { date, project, service, gross: 0, net: 0 };
      row.gross += gross;
      row.net += net;
      rows.set(key, row);
    }
    const other = [...currencies].filter((c) => c !== "USD");
    return {
      daily: [...rows.values()].map((r) => ({ ...r, gross: money(r.gross), net: money(r.net) })),
      dailyFrom: from,
      notes: other.length ? [`Amounts are in ${other.join(", ")}, not US dollars, and are not converted.`] : [],
    };
  },
};
