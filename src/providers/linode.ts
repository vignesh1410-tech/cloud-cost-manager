import { oauthAccess } from "../oauth";
import { secretValue } from "../settings";
import type { CostRow, Provider, ProviderResult } from "../types";
import { fetchJson, isoMonth, money } from "../util";

/**
 * Akamai Cloud (Linode): monthly only. Earlier months come from invoice items; the current
 * month is the uninvoiced balance, which Linode reports as one total.
 */

const API = "https://api.linode.com/v4";

interface Invoices {
  data: Array<{ id: number; date: string }>;
}
interface Items {
  data: Array<{ label?: string; type?: string; total?: number; amount?: number; from?: string | null }>;
  pages?: number;
}
interface Account {
  balance_uninvoiced?: number;
}

export const linodeProvider: Provider = {
  id: "linode",
  name: "Akamai Cloud (Linode)",
  category: "cloud",
  schedule: "frequent",
  oauth: "linode",
  setup: {
    secrets: ["LINODE_TOKEN"],
    optional: ["LINODE_PROJECT"],
    hint: "Create a personal access token with Account read-only access and store it as a Worker secret.",
    docs: "https://techdocs.akamai.com/linode-api/reference/get-invoice-items",
  },
  notes: [
    "Linode reports whole months only: earlier months from invoice items, this month from the uninvoiced balance (one total, network transfer excluded).",
    "The whole account counts as one project, named by LINODE_PROJECT if set. Daily views leave Linode out.",
  ],
  async fetchCosts(env, ctx): Promise<ProviderResult> {
    const headers = {
      Authorization: `Bearer ${secretValue(env, "LINODE_TOKEN") ?? (await oauthAccess(env, "linode")).accessToken}`,
      "X-Filter": JSON.stringify({ "+order_by": "date", "+order": "desc" }),
    };
    const project = ctx.project(secretValue(env, "LINODE_PROJECT") ?? "");
    const [account, invoices] = await Promise.all([
      fetchJson<Account>(`${API}/account`, { headers: { Authorization: headers.Authorization } }, "Linode account"),
      fetchJson<Invoices>(`${API}/account/invoices?page_size=25`, { headers }, "Linode invoices"),
    ]);
    const rows = new Map<string, CostRow>();
    const add = (month: string, service: string, amount: number) => {
      const key = `${month}|${service}`;
      const row = rows.get(key) ?? { date: month, project, service, gross: 0, net: 0 };
      if (amount > 0) row.gross += amount;
      row.net += amount;
      rows.set(key, row);
    };
    for (const inv of invoices.data.slice(0, 12)) {
      const items = await fetchJson<Items>(
        `${API}/account/invoices/${inv.id}/items?page_size=500`,
        { headers: { Authorization: headers.Authorization } },
        "Linode invoice items",
      );
      for (const it of items.data) {
        const amount = Number(it.total ?? it.amount ?? 0);
        if (!amount) continue;
        // An item's `from` is the start of the period it bills; the invoice date is the month after.
        const month = (it.from ?? inv.date).slice(0, 7);
        add(month, it.label || it.type || "Other", amount);
      }
    }
    const current = Number(account.balance_uninvoiced ?? 0);
    if (current) add(isoMonth(ctx.now), "Uninvoiced this month", current);
    return {
      daily: [],
      monthly: [...rows.values()].map((r) => ({ ...r, gross: money(r.gross), net: money(r.net) })),
      monthlyOnly: true,
    };
  },
};
