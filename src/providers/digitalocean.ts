import { oauthAccess } from "../oauth";
import { secretValue } from "../settings";
import type { CostRow, Provider, ProviderResult } from "../types";
import { fetchJson, money } from "../util";

/**
 * DigitalOcean bills by month. Invoices and the current month's invoice preview list
 * every line with its DigitalOcean project, so this provider reports monthly rows only.
 */

const API = "https://api.digitalocean.com/v2/customers/my";

interface InvoiceList {
  invoices: Array<{ invoice_uuid: string; invoice_period: string; amount: string }>;
  invoice_preview?: { invoice_uuid: string; invoice_period: string; amount: string } | null;
  links?: { pages?: { next?: string } };
}
interface InvoiceItems {
  invoice_items: Array<{
    product?: string;
    category?: string;
    amount?: string;
    project_name?: string;
    description?: string;
  }>;
  links?: { pages?: { next?: string } };
}

async function invoiceRows(
  headers: HeadersInit,
  uuid: string,
  month: string,
  project: (raw: string) => string,
): Promise<CostRow[]> {
  const rows = new Map<string, CostRow>();
  let url: string | undefined = `${API}/invoices/${encodeURIComponent(uuid)}?per_page=200`;
  for (let i = 0; url && i < 50; i++) {
    const page: InvoiceItems = await fetchJson<InvoiceItems>(url, { headers }, "DigitalOcean invoice");
    for (const item of page.invoice_items) {
      const amount = Number.parseFloat(item.amount ?? "0");
      if (!Number.isFinite(amount) || amount === 0) continue;
      const p = project(item.project_name ?? "");
      const service = item.product || item.category || "Other";
      const key = `${p}|${service}`;
      const row = rows.get(key) ?? { date: month, project: p, service, gross: 0, net: 0 };
      // Credits appear as negative lines; keep them out of "before credits".
      if (amount > 0) row.gross += amount;
      row.net += amount;
      rows.set(key, row);
    }
    url = page.links?.pages?.next;
  }
  return [...rows.values()].map((r) => ({ ...r, gross: money(r.gross), net: money(r.net) }));
}

export const digitaloceanProvider: Provider = {
  id: "digitalocean",
  name: "DigitalOcean",
  category: "cloud",
  schedule: "frequent",
  oauth: "digitalocean",
  setup: {
    secrets: ["DIGITALOCEAN_TOKEN"],
    hint: "Create a personal access token with read access to billing and store it as a Worker secret.",
    docs: "https://docs.digitalocean.com/reference/api/digitalocean/#tag/Billing",
  },
  notes: [
    "DigitalOcean reports whole months only: the current month comes from the invoice preview, earlier months from invoices.",
    "Projects are DigitalOcean projects. Daily views leave DigitalOcean out.",
  ],
  async fetchCosts(env, ctx): Promise<ProviderResult> {
    const token = secretValue(env, "DIGITALOCEAN_TOKEN") ?? (await oauthAccess(env, "digitalocean")).accessToken;
    const headers = { Authorization: `Bearer ${token}` };
    const list = await fetchJson<InvoiceList>(`${API}/invoices?per_page=13`, { headers }, "DigitalOcean invoices");
    const targets: Array<{ uuid: string; month: string }> = [];
    if (list.invoice_preview) {
      targets.push({ uuid: list.invoice_preview.invoice_uuid, month: list.invoice_preview.invoice_period });
    }
    for (const inv of list.invoices.slice(0, 12)) targets.push({ uuid: inv.invoice_uuid, month: inv.invoice_period });
    const monthly: CostRow[] = [];
    for (const t of targets) monthly.push(...(await invoiceRows(headers, t.uuid, t.month.slice(0, 7), ctx.project)));
    return { daily: [], monthly, monthlyOnly: true };
  },
};
