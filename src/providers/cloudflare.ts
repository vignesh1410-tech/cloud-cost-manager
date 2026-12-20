import { secretValue } from "../settings";
import type { CostRow, Provider, ProviderResult } from "../types";
import { fetchJson, isoDay, money } from "../util";

/**
 * Cloudflare billable usage (pay-as-you-go, FOCUS format) for the current billing period.
 * Projects are zone names; account-level usage (Workers, R2, KV) shows as Unassigned.
 */

interface Usage {
  result: Array<{
    ChargePeriodStart?: string;
    BilledCost?: number | string;
    EffectiveCost?: number | string;
    ServiceName?: string;
    ZoneName?: string | null;
    BillingCurrency?: string;
  }>;
}

const num = (v: unknown) => {
  const n = typeof v === "string" ? Number.parseFloat(v) : Number(v ?? 0);
  return Number.isFinite(n) ? n : 0;
};

export const cloudflareProvider: Provider = {
  id: "cloudflare",
  name: "Cloudflare",
  category: "cloud",
  schedule: "frequent",
  setup: {
    secrets: ["CLOUDFLARE_BILLING_TOKEN", "CLOUDFLARE_ACCOUNT_ID"],
    hint: "Create an API token with Billing Read on the account and store it with the account ID.",
    docs: "https://developers.cloudflare.com/api/resources/billing/subresources/usage/methods/paygo/",
  },
  notes: [
    "Pay-as-you-go usage for the current Cloudflare billing period only. Fixed plan fees and earlier periods are not included.",
    "Projects are zone names; account-level products such as Workers and R2 show as Unassigned.",
  ],
  async fetchCosts(env, ctx): Promise<ProviderResult> {
    const account = encodeURIComponent(secretValue(env, "CLOUDFLARE_ACCOUNT_ID")!);
    const res = await fetchJson<Usage>(
      `https://api.cloudflare.com/client/v4/accounts/${account}/billable-usage`,
      { headers: { Authorization: `Bearer ${secretValue(env, "CLOUDFLARE_BILLING_TOKEN")}` } },
      "Cloudflare billable usage",
    );
    const rows = new Map<string, CostRow>();
    let first = "";
    for (const u of res.result ?? []) {
      if (!u.ChargePeriodStart) continue;
      const gross = num(u.BilledCost);
      const net = u.EffectiveCost === undefined ? gross : num(u.EffectiveCost);
      if (!gross && !net) continue;
      const date = isoDay(new Date(u.ChargePeriodStart));
      if (!first || date < first) first = date;
      const project = ctx.project(u.ZoneName ?? "");
      const service = u.ServiceName || "Other";
      const key = `${date}|${project}|${service}`;
      const row = rows.get(key) ?? { date, project, service, gross: 0, net: 0 };
      row.gross += gross;
      row.net += net;
      rows.set(key, row);
    }
    return {
      daily: [...rows.values()].map((r) => ({ ...r, gross: money(r.gross), net: money(r.net) })),
      dailyFrom: first || undefined,
    };
  },
};
