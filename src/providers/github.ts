import { oauthAccess } from "../oauth";
import { secretValue } from "../settings";
import type { CostRow, Provider, ProviderResult } from "../types";
import { fetchJson, money, startOfUtcDay } from "../util";

/**
 * GitHub billing usage (enhanced billing platform): metered Actions, Packages, Codespaces,
 * Copilot and storage, by day and repository. Works for a personal account
 * (GITHUB_BILLING_USER) or an organization (GITHUB_BILLING_ORG).
 */

interface UsageResponse {
  usageItems: Array<{
    date: string;
    product?: string;
    sku?: string;
    grossAmount?: number;
    netAmount?: number;
    repositoryName?: string | null;
  }>;
}

export const githubProvider: Provider = {
  id: "github",
  name: "GitHub",
  category: "platform",
  schedule: "frequent",
  oauth: "github",
  setup: {
    secrets: ["GITHUB_BILLING_TOKEN"],
    optional: ["GITHUB_BILLING_USER", "GITHUB_BILLING_ORG"],
    hint: "Create a fine-grained token (personal: Plan read; organization: Administration read) and set GITHUB_BILLING_USER or GITHUB_BILLING_ORG.",
    docs: "https://docs.github.com/en/rest/billing/usage",
  },
  notes: [
    "Metered GitHub usage (Actions, Packages, Codespaces, Copilot, storage) by day. Fixed plan seats are not included.",
    "Projects are repository names; usage without a repository shows as Unassigned.",
    "Before credits is the gross amount; after credits subtracts GitHub's included free usage.",
  ],
  isConfigured(env) {
    return Boolean(
      secretValue(env, "GITHUB_BILLING_TOKEN") &&
      (secretValue(env, "GITHUB_BILLING_USER") || secretValue(env, "GITHUB_BILLING_ORG")),
    );
  },
  async fetchCosts(env, ctx): Promise<ProviderResult> {
    // An API key wins; otherwise the signed-in account (its own login unless an org is set).
    const keyed = Boolean(secretValue(env, "GITHUB_BILLING_TOKEN"));
    const signin = keyed ? null : await oauthAccess(env, "github");
    const token = keyed ? secretValue(env, "GITHUB_BILLING_TOKEN")! : signin!.accessToken;
    const org = secretValue(env, "GITHUB_BILLING_ORG");
    const user = secretValue(env, "GITHUB_BILLING_USER") ?? signin?.meta?.login;
    if (!org && !user) throw new Error("Set GITHUB_BILLING_USER or GITHUB_BILLING_ORG");
    const base = org
      ? `https://api.github.com/organizations/${encodeURIComponent(org)}/settings/billing/usage`
      : `https://api.github.com/users/${encodeURIComponent(user ?? "")}/settings/billing/usage`;
    const headers = {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2026-03-10",
      "User-Agent": "cloud-cost-manager",
    };
    const today = startOfUtcDay(ctx.now);
    const years = [today.getUTCFullYear() - 1, today.getUTCFullYear()];
    const rows = new Map<string, CostRow>();
    for (const year of years) {
      const res = await fetchJson<UsageResponse>(`${base}?year=${year}`, { headers }, "GitHub billing usage");
      for (const u of res.usageItems ?? []) {
        const gross = Number(u.grossAmount ?? 0);
        const net = Number(u.netAmount ?? 0);
        if (!gross && !net) continue;
        const date = u.date.slice(0, 10);
        const project = ctx.project(u.repositoryName ?? "");
        const service = [u.product, u.sku].filter(Boolean).join(" · ") || "Other";
        const key = `${date}|${project}|${service}`;
        const row = rows.get(key) ?? { date, project, service, gross: 0, net: 0 };
        row.gross += gross;
        row.net += net;
        rows.set(key, row);
      }
    }
    return {
      daily: [...rows.values()].map((r) => ({ ...r, gross: money(r.gross), net: money(r.net) })),
      dailyFrom: `${years[0]}-01-01`,
    };
  },
};
