import { secretValue } from "../settings";
import type { CostRow, Provider, ProviderResult } from "../types";
import { fetchJson, money } from "../util";

/**
 * MongoDB Atlas: line items of the pending (current) invoice and recent invoices.
 * Authenticates with an Atlas service account (OAuth client credentials); the older
 * API-key method needs HTTP Digest, which this Worker does not implement.
 * Projects are Atlas projects (groupName).
 */

const BASE = "https://cloud.mongodb.com";
const ACCEPT = "application/vnd.atlas.2023-01-01+json";

interface LineItem {
  groupName?: string;
  sku?: string;
  totalPriceCents?: number;
  startDate?: string;
  clusterName?: string;
}
interface Invoice {
  id: string;
  lineItems?: LineItem[];
  startDate?: string;
}
interface InvoiceList {
  results: Array<{ id: string; startDate?: string }>;
}

async function token(clientId: string, secret: string): Promise<string> {
  const res = await fetchJson<{ access_token: string }>(
    `${BASE}/api/oauth/token`,
    {
      method: "POST",
      headers: {
        Authorization: `Basic ${btoa(`${clientId}:${secret}`)}`,
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json",
      },
      body: "grant_type=client_credentials",
    },
    "Atlas OAuth",
  );
  return res.access_token;
}

export const mongodbProvider: Provider = {
  id: "mongodb",
  name: "MongoDB Atlas",
  category: "platform",
  schedule: "frequent",
  setup: {
    secrets: ["ATLAS_CLIENT_ID", "ATLAS_CLIENT_SECRET", "ATLAS_ORG_ID"],
    hint: "Create an organization service account with the Organization Billing Viewer role and store its client ID, secret and the organization ID.",
    docs: "https://www.mongodb.com/docs/atlas/reference/api-resources-spec/v2/#tag/Invoices",
  },
  notes: [
    "From Atlas invoice line items: the pending invoice for this month and the last 12 invoices.",
    "Projects are Atlas projects. Services are Atlas SKUs.",
  ],
  async fetchCosts(env, ctx): Promise<ProviderResult> {
    const org = encodeURIComponent(secretValue(env, "ATLAS_ORG_ID")!);
    const bearer = await token(secretValue(env, "ATLAS_CLIENT_ID")!, secretValue(env, "ATLAS_CLIENT_SECRET")!);
    const headers = { Authorization: `Bearer ${bearer}`, Accept: ACCEPT };
    const pending = await fetchJson<Invoice>(
      `${BASE}/api/atlas/v2/orgs/${org}/invoices/pending`,
      { headers },
      "Atlas pending invoice",
    );
    const list = await fetchJson<InvoiceList>(
      `${BASE}/api/atlas/v2/orgs/${org}/invoices?itemsPerPage=12`,
      { headers },
      "Atlas invoices",
    );
    const invoices: Invoice[] = [pending];
    for (const inv of list.results.slice(0, 12)) {
      if (inv.id === pending.id) continue;
      invoices.push(
        await fetchJson<Invoice>(
          `${BASE}/api/atlas/v2/orgs/${org}/invoices/${encodeURIComponent(inv.id)}`,
          { headers },
          "Atlas invoice",
        ),
      );
    }
    const rows = new Map<string, CostRow>();
    let first = "";
    for (const inv of invoices) {
      for (const li of inv.lineItems ?? []) {
        const amount = (li.totalPriceCents ?? 0) / 100;
        if (!amount || !li.startDate) continue;
        const date = li.startDate.slice(0, 10);
        if (!first || date < first) first = date;
        const project = ctx.project(li.groupName ?? "");
        const service = li.sku ?? "Other";
        const key = `${date}|${project}|${service}`;
        const row = rows.get(key) ?? { date, project, service, gross: 0, net: 0 };
        if (amount > 0) row.gross += amount;
        row.net += amount;
        rows.set(key, row);
      }
    }
    return {
      daily: [...rows.values()].map((r) => ({ ...r, gross: money(r.gross), net: money(r.net) })),
      dailyFrom: first || undefined,
    };
  },
};
