import { oauthAccess } from "../oauth";
import { secretValue } from "../settings";
import type { CostRow, Provider, ProviderResult } from "../types";
import { addDays, fetchJson, intVar, isoDay, money, startOfUtcDay } from "../util";

/**
 * Azure Cost Management Query API for one subscription, grouped by the Project tag and
 * by service. Authenticates as an app registration (client credentials) that has the
 * Cost Management Reader role on the subscription.
 */

interface QueryResult {
  properties: {
    nextLink?: string | null;
    columns: Array<{ name: string; type: string }>;
    rows: Array<Array<string | number | null>>;
  };
}

async function azureToken(tenant: string, clientId: string, secret: string): Promise<string> {
  const res = await fetchJson<{ access_token: string }>(
    `https://login.microsoftonline.com/${encodeURIComponent(tenant)}/oauth2/v2.0/token`,
    {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "client_credentials",
        client_id: clientId,
        client_secret: secret,
        scope: "https://management.azure.com/.default",
      }),
    },
    "Azure sign-in",
  );
  return res.access_token;
}

export const azureProvider: Provider = {
  id: "azure",
  name: "Azure",
  category: "cloud",
  schedule: "twice_daily",
  oauth: "azure",
  setup: {
    secrets: ["AZURE_TENANT_ID", "AZURE_CLIENT_ID", "AZURE_CLIENT_SECRET", "AZURE_SUBSCRIPTION_ID"],
    hint: "Create an app registration, give it the Cost Management Reader role on the subscription, and store the four IDs and the secret.",
    docs: "https://learn.microsoft.com/en-us/rest/api/cost-management/query/usage",
  },
  notes: [
    "From the Cost Management Query API (actual cost) for one subscription, by day. Refreshed every 12 hours, as Microsoft asks.",
    "Projects use the Project tag on Azure resources; untagged cost shows as Unassigned.",
    "Amounts are in the subscription's billing currency. If that is not US dollars, the card says so.",
  ],
  async fetchCosts(env, ctx): Promise<ProviderResult> {
    // The app registration's own secret (client credentials) wins; otherwise the signed-in account.
    const keyed = ["AZURE_TENANT_ID", "AZURE_CLIENT_ID", "AZURE_CLIENT_SECRET", "AZURE_SUBSCRIPTION_ID"].every((n) =>
      secretValue(env, n),
    );
    const signin = keyed ? null : await oauthAccess(env, "azure");
    const bearer = keyed
      ? await azureToken(
          secretValue(env, "AZURE_TENANT_ID")!,
          secretValue(env, "AZURE_CLIENT_ID")!,
          secretValue(env, "AZURE_CLIENT_SECRET")!,
        )
      : signin!.accessToken;
    const subId = keyed ? secretValue(env, "AZURE_SUBSCRIPTION_ID") : signin!.meta?.subscriptionId;
    if (!subId) throw new Error("No Azure subscription found for the signed-in account");
    const sub = encodeURIComponent(subId);
    const tag = env.AWS_PROJECT_TAG || "Project";
    const today = startOfUtcDay(ctx.now);
    // The Query API accepts at most one year per request.
    const from = isoDay(addDays(today, -Math.min(intVar(env.HISTORY_DAYS, 365), 364)));
    const body = {
      type: "ActualCost",
      timeframe: "Custom",
      timePeriod: { from: `${from}T00:00:00Z`, to: `${isoDay(today)}T23:59:59Z` },
      dataset: {
        granularity: "Daily",
        aggregation: { totalCost: { name: "Cost", function: "Sum" } },
        grouping: [
          { type: "TagKey", name: tag },
          { type: "Dimension", name: "ServiceName" },
        ],
      },
    };
    const headers = { Authorization: `Bearer ${bearer}`, "Content-Type": "application/json" };
    let url: string | null | undefined =
      `https://management.azure.com/subscriptions/${sub}/providers/Microsoft.CostManagement/query?api-version=2023-11-01`;
    const rows = new Map<string, CostRow>();
    const currencies = new Set<string>();
    for (let i = 0; url && i < 20; i++) {
      const res: QueryResult = await fetchJson<QueryResult>(
        url,
        { method: "POST", headers, body: JSON.stringify(body) },
        "Azure cost query",
      );
      const cols = res.properties.columns.map((c) => c.name.toLowerCase());
      const ix = (n: string) => cols.indexOf(n);
      for (const r of res.properties.rows) {
        const amount = Number(r[ix("cost")] ?? 0);
        if (!amount) continue;
        const d = String(r[ix("usagedate")] ?? "");
        const date = `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}`;
        const project = ctx.project(String(r[ix("tagvalue")] ?? ""));
        const service = String(r[ix("servicename")] ?? "Other");
        const cur = r[ix("currency")];
        if (cur) currencies.add(String(cur));
        const key = `${date}|${project}|${service}`;
        const row = rows.get(key) ?? { date, project, service, gross: 0, net: 0 };
        row.gross += amount;
        row.net += amount;
        rows.set(key, row);
      }
      url = res.properties.nextLink;
    }
    const notes: string[] = [];
    const other = [...currencies].filter((c) => c.toUpperCase() !== "USD");
    if (other.length) notes.push(`Amounts are in ${other.join(", ")}, not US dollars, and are not converted.`);
    return {
      daily: [...rows.values()].map((r) => ({ ...r, gross: money(r.gross), net: money(r.net) })),
      dailyFrom: from,
      notes,
    };
  },
};
