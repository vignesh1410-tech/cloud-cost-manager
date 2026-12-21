/**
 * Fixed-price subscriptions that have no billing API (an Apple Developer membership, a domain, a
 * SaaS plan). The owner types them in on the Settings page; they are stored in KV and turned into
 * cost rows here, so the dashboard, the Projects page and the MCP tools count them like any other
 * provider. A yearly price is spread evenly over the months, the way a monthly budget sees it.
 *
 * This file imports types only, so `node --test` can load it without a bundler.
 */
import type { CostRow, ProviderSnapshot } from "./types";

export const SUBSCRIPTIONS_ID = "subscriptions";
const KEY = "settings:subscriptions";
const MAX_ITEMS = 50;
const MAX_NAME = 60;
const MAX_PROJECT = 100;
const MAX_AMOUNT = 1_000_000;
/** Daily rows cover the same window as AWS (92 days); monthly rows cover 13 calendar months. */
export const DAILY_DAYS = 92;
export const MONTHS = 13;

export interface Subscription {
  name: string;
  /** Project as typed; empty means Unassigned. */
  project: string;
  /** Price in USD for one period. */
  amount: number;
  period: "month" | "year";
  /** First day it is paid for (YYYY-MM-DD). */
  since: string;
  /** Last day it is paid for (YYYY-MM-DD), when it was cancelled. */
  until?: string;
}

export interface Subscriptions {
  items: Subscription[];
  updatedAt?: string;
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;

function validDate(v: unknown): v is string {
  if (typeof v !== "string" || !DATE.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}

function text(v: unknown, max: number): string | null {
  if (typeof v !== "string") return null;
  const s = v.trim().replace(/\s+/g, " ");
  return s.length <= max ? s : null;
}

/** Checks and normalises the list from the browser. Returns an error message for bad input. */
export function validateSubscriptions(input: unknown): Subscription[] | string {
  if (!Array.isArray(input)) return "items must be a list";
  if (input.length > MAX_ITEMS) return `at most ${MAX_ITEMS} subscriptions`;
  const out: Subscription[] = [];
  for (const [i, raw] of input.entries()) {
    const n = i + 1;
    if (!raw || typeof raw !== "object") return `row ${n} is not an object`;
    const r = raw as Record<string, unknown>;
    const name = text(r.name, MAX_NAME);
    if (!name) return `row ${n}: give it a name of 1 to ${MAX_NAME} characters`;
    const project = text(r.project ?? "", MAX_PROJECT);
    if (project === null) return `row ${n}: the project name is too long`;
    const amount = typeof r.amount === "number" ? r.amount : Number.NaN;
    if (!Number.isFinite(amount) || amount <= 0 || amount > MAX_AMOUNT) {
      return `row ${n}: the price must be more than 0 and at most ${MAX_AMOUNT}`;
    }
    if (r.period !== "month" && r.period !== "year") return `row ${n}: choose per month or per year`;
    if (!validDate(r.since)) return `row ${n}: the start date is not a date`;
    let until: string | undefined;
    if (r.until !== undefined && r.until !== null && r.until !== "") {
      if (!validDate(r.until)) return `row ${n}: the end date is not a date`;
      if (r.until < r.since) return `row ${n}: the end date is before the start date`;
      until = r.until;
    }
    out.push({
      name,
      project,
      amount: Math.round(amount * 100) / 100,
      period: r.period,
      since: r.since,
      ...(until ? { until } : {}),
    });
  }
  return out;
}

export async function readSubscriptions(env: Env): Promise<Subscriptions> {
  const s = await env.CACHE.get<Subscriptions>(KEY, "json");
  return { items: Array.isArray(s?.items) ? s.items : [], updatedAt: s?.updatedAt };
}

export async function writeSubscriptions(env: Env, items: Subscription[]): Promise<Subscriptions> {
  const next: Subscriptions = { items, updatedAt: new Date().toISOString() };
  await env.CACHE.put(KEY, JSON.stringify(next));
  return next;
}

// ---------- cost rows ----------

const DAY_MS = 86_400_000;
const iso = (d: Date) => d.toISOString().slice(0, 10);
const dayDate = (s: string) => new Date(`${s}T00:00:00Z`);
const daysInMonth = (y: number, m: number) => new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
const round = (n: number) => Math.round(n * 10_000) / 10_000;

/** What one calendar month of the subscription costs. */
export function monthlyPrice(s: Subscription): number {
  return s.period === "year" ? s.amount / 12 : s.amount;
}

/**
 * Daily rows for the last DAILY_DAYS days and monthly rows for the last MONTHS months, today
 * included. A day costs the month's price divided by the days in that month, so a full month adds
 * up to the monthly price and the current month counts only the days so far.
 */
export function subscriptionRows(
  items: Subscription[],
  now: Date,
  project: (raw: string) => string,
): { daily: CostRow[]; monthly: CostRow[]; dailyFrom: string } {
  const today = iso(now);
  const dailyFrom = iso(new Date(dayDate(today).getTime() - (DAILY_DAYS - 1) * DAY_MS));
  const daily: CostRow[] = [];
  const monthly: CostRow[] = [];
  for (const s of items) {
    const proj = project(s.project);
    const last = s.until && s.until < today ? s.until : today;
    if (s.since > last) continue;
    const price = monthlyPrice(s);
    // Daily rows.
    const start = s.since > dailyFrom ? s.since : dailyFrom;
    for (let t = dayDate(start).getTime(), end = dayDate(last).getTime(); t <= end; t += DAY_MS) {
      const d = new Date(t);
      const v = round(price / daysInMonth(d.getUTCFullYear(), d.getUTCMonth()));
      daily.push({ date: iso(d), project: proj, service: s.name, gross: v, net: v });
    }
    // Monthly rows: the days of each month it was active, today included.
    for (let k = MONTHS - 1; k >= 0; k--) {
      const y = now.getUTCFullYear();
      const m = now.getUTCMonth() - k;
      const first = new Date(Date.UTC(y, m, 1));
      const dim = daysInMonth(first.getUTCFullYear(), first.getUTCMonth());
      const monthFirst = iso(first);
      const monthLast = iso(new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth(), dim)));
      const from = s.since > monthFirst ? s.since : monthFirst;
      const to = last < monthLast ? last : monthLast;
      if (from > to) continue;
      const days = Math.round((dayDate(to).getTime() - dayDate(from).getTime()) / DAY_MS) + 1;
      const v = round((price * days) / dim);
      monthly.push({ date: monthFirst.slice(0, 7), project: proj, service: s.name, gross: v, net: v });
    }
  }
  return { daily, monthly, dailyFrom };
}

/** The subscriptions as one dashboard provider, or null when the list is empty. */
export function subscriptionSnapshot(
  subs: Subscriptions,
  now: Date,
  project: (raw: string) => string,
): ProviderSnapshot | null {
  if (!subs.items.length) return null;
  const rows = subscriptionRows(subs.items, now, project);
  const yearly = subs.items.filter((s) => s.period === "year").length;
  return {
    id: SUBSCRIPTIONS_ID,
    name: "Subscriptions",
    category: "platform",
    status: "ok",
    // Built from the list on every request, so the data is as fresh as the list.
    fetchedAt: now.toISOString(),
    currency: "USD",
    daily: rows.daily,
    dailyFrom: rows.dailyFrom,
    monthly: rows.monthly,
    notes: [
      "Fixed prices typed in on the Settings page, not read from a bill. Check them against your receipts.",
      ...(yearly ? ["Yearly prices are spread evenly over the 12 months."] : []),
    ],
    extra: { manual: true, editedAt: subs.updatedAt },
    setup: {
      secrets: [],
      hint: "Add fixed-price subscriptions on the Settings page.",
      docs: "/settings#subscriptions",
    },
  };
}
