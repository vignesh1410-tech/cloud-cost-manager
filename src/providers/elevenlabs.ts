import type { CostRow, Provider, ProviderResult } from "../types";
import { addDays, fetchJson, intVar, isoDay, money, startOfUtcDay } from "../util";

/**
 * ElevenLabs bills a flat monthly plan with a credit allowance. This provider reads the
 * plan (GET /v1/user/subscription) and daily credit use per API key
 * (GET /v1/usage/character-stats), then values each credit at plan price / credit limit.
 * Projects map to API key names: name each key after its project.
 */

const API = "https://api.elevenlabs.io";

interface Subscription {
  tier?: string;
  status?: string;
  currency?: string;
  billing_period?: string;
  character_count?: number;
  character_limit?: number;
  next_character_count_reset_unix?: number;
  next_invoice?: { amount_due_cents?: number } | null;
}
interface CharacterStats {
  time: number[];
  usage: Record<string, number[]>;
}

export const elevenlabsProvider: Provider = {
  id: "elevenlabs",
  name: "ElevenLabs",
  schedule: "frequent",
  setup: {
    secrets: ["ELEVENLABS_API_KEY"],
    optional: ["ELEVENLABS_PLAN_PRICE_USD"],
    hint: "Create an API key with User read access, store it as a Worker secret, and set the monthly plan price.",
    docs: "https://elevenlabs.io/docs/api-reference/usage/get",
  },
  notes: [
    "ElevenLabs bills a flat monthly plan. Cost here is credit use valued at plan price divided by the credit allowance.",
    "The current plan's rate is applied to all history.",
    "Projects are API key names. Name each key after its project.",
  ],
  isConfigured(env) {
    return Boolean(env.ELEVENLABS_API_KEY);
  },
  async fetchCosts(env, ctx): Promise<ProviderResult> {
    const headers = { "xi-api-key": env.ELEVENLABS_API_KEY!, accept: "application/json" };
    const sub = await fetchJson<Subscription>(`${API}/v1/user/subscription`, { headers }, "ElevenLabs subscription");

    const configured = Number.parseFloat(env.ELEVENLABS_PLAN_PRICE_USD ?? "");
    const invoice = sub.next_invoice?.amount_due_cents;
    const planPrice = Number.isFinite(configured)
      ? configured
      : typeof invoice === "number" && sub.currency?.toLowerCase() === "usd"
        ? invoice / 100
        : null;
    const limit = sub.character_limit ?? 0;
    const perCredit = planPrice !== null && limit > 0 ? planPrice / limit : null;

    const today = startOfUtcDay(ctx.now);
    const from = addDays(today, -Math.min(intVar(env.HISTORY_DAYS, 365), 365));
    const url = new URL(`${API}/v1/usage/character-stats`);
    url.searchParams.set("start_unix", String(from.getTime()));
    url.searchParams.set("end_unix", String(addDays(today, 1).getTime()));
    url.searchParams.set("breakdown_type", "api_keys");
    url.searchParams.set("aggregation_interval", "day");
    const stats = await fetchJson<CharacterStats>(url.toString(), { headers }, "ElevenLabs usage");

    const daily: CostRow[] = [];
    const creditsByProject = new Map<string, number>();
    for (const [keyName, values] of Object.entries(stats.usage ?? {})) {
      const project = ctx.project(keyName === "All" || keyName === "Other" ? "" : keyName);
      values.forEach((credits, i) => {
        if (!credits) return;
        const ts = stats.time[i];
        if (ts === undefined) return;
        const date = isoDay(new Date(ts));
        creditsByProject.set(project, (creditsByProject.get(project) ?? 0) + credits);
        const cost = perCredit !== null ? money(credits * perCredit) : 0;
        daily.push({ date, project, service: "Credits", gross: cost, net: cost });
      });
    }

    const notes: string[] = [];
    if (planPrice === null) {
      notes.push("Plan price unknown: set ELEVENLABS_PLAN_PRICE_USD to turn credit use into dollars.");
    }

    return {
      daily,
      dailyFrom: isoDay(from),
      notes,
      extra: {
        plan: {
          tier: sub.tier ?? null,
          status: sub.status ?? null,
          priceUsd: planPrice,
          creditsUsed: sub.character_count ?? null,
          creditLimit: sub.character_limit ?? null,
          resetsAt: sub.next_character_count_reset_unix
            ? new Date(sub.next_character_count_reset_unix * 1000).toISOString()
            : null,
        },
      },
    };
  },
};
