import { secretValue } from "../settings";
import type { CostRow, Provider, ProviderResult } from "../types";
import { addDays, fetchJson, intVar, isoDay, money, startOfUtcDay } from "../util";

/**
 * Twilio Usage Records (daily). The `totalprice` category is the account's total for each
 * day; per-product categories overlap (a parent category includes its children), so the
 * service split uses only top-level product categories.
 */

const PRODUCTS: Record<string, string> = {
  sms: "SMS",
  mms: "MMS",
  calls: "Voice",
  phonenumbers: "Phone numbers",
  recordings: "Recordings",
  transcriptions: "Transcriptions",
  verify: "Verify",
  conversations: "Conversations",
  wireless: "Wireless",
  lookups: "Lookup",
};

interface UsagePage {
  usage_records: Array<{ category: string; price: string | null; start_date: string; price_unit?: string }>;
  next_page_uri?: string | null;
}

export const twilioProvider: Provider = {
  id: "twilio",
  name: "Twilio",
  category: "communications",
  schedule: "frequent",
  setup: {
    secrets: ["TWILIO_ACCOUNT_SID", "TWILIO_API_KEY_SID", "TWILIO_API_KEY_SECRET"],
    optional: ["TWILIO_PROJECT"],
    hint: "Create a Standard API key in the Twilio Console and store the Account SID, key SID and key secret as Worker secrets.",
    docs: "https://www.twilio.com/docs/usage/api/usage-record",
  },
  notes: [
    "From Twilio Usage Records, by day. Services are Twilio's top-level product categories; the rest shows as Other.",
    "The whole account counts as one project, named by TWILIO_PROJECT if set. Non-USD prices are left out.",
  ],
  async fetchCosts(env, ctx): Promise<ProviderResult> {
    const sid = secretValue(env, "TWILIO_ACCOUNT_SID")!;
    const auth = btoa(`${secretValue(env, "TWILIO_API_KEY_SID")}:${secretValue(env, "TWILIO_API_KEY_SECRET")}`);
    const headers = { Authorization: `Basic ${auth}` };
    const today = startOfUtcDay(ctx.now);
    const from = isoDay(addDays(today, -intVar(env.HISTORY_DAYS, 365)));
    const project = ctx.project(secretValue(env, "TWILIO_PROJECT") ?? "");

    // One request per category keeps each response to one record a day (at most 366, one page).
    const daily365 = async (category: string) => {
      const out = new Map<string, number>();
      const url =
        `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(sid)}/Usage/Records/Daily.json` +
        `?Category=${category}&StartDate=${from}&EndDate=${isoDay(today)}&PageSize=1000`;
      const page = await fetchJson<UsagePage>(url, { headers }, "Twilio usage");
      for (const r of page.usage_records) {
        const price = Number.parseFloat(r.price ?? "0");
        if (!Number.isFinite(price) || price === 0) continue;
        if (r.price_unit && r.price_unit.toLowerCase() !== "usd") continue;
        out.set(r.start_date, (out.get(r.start_date) ?? 0) + price);
      }
      return out;
    };
    const totals = await daily365("totalprice");
    const byProduct = new Map<string, number>();
    for (const [category, label] of Object.entries(PRODUCTS)) {
      for (const [date, v] of await daily365(category)) byProduct.set(`${date}|${label}`, v);
    }

    const daily: CostRow[] = [];
    for (const [date, total] of totals) {
      let named = 0;
      for (const [k, v] of byProduct) {
        const [d, service] = k.split("|") as [string, string];
        if (d !== date) continue;
        named += v;
        daily.push({ date, project, service, gross: money(v), net: money(v) });
      }
      const rest = total - named;
      if (Math.abs(rest) >= 0.005)
        daily.push({ date, project, service: "Other", gross: money(rest), net: money(rest) });
    }
    return { daily, dailyFrom: from };
  },
};
