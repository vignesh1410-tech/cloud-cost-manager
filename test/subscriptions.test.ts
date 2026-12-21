import assert from "node:assert/strict";
import { test } from "node:test";
import {
  DAILY_DAYS,
  MONTHS,
  subscriptionRows,
  subscriptionSnapshot,
  validateSubscriptions,
  type Subscription,
} from "../src/subscriptions.ts";

const same = (s: string) => s || "Unassigned";
const sum = (rows: { gross: number }[]) => rows.reduce((t, r) => t + r.gross, 0);
const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 0.01, `${a} is not ${b}`);

const monthly: Subscription = { name: "Plan", project: "Penalty Pro", amount: 30, period: "month", since: "2025-01-01" };
const yearly: Subscription = { name: "Dev", project: "", amount: 99, period: "year", since: "2025-01-01" };

test("a full past month adds up to the monthly price", () => {
  const { daily, monthly: months } = subscriptionRows([monthly], new Date("2026-12-21T10:00:00Z"), same);
  near(sum(daily.filter((r) => r.date.startsWith("2026-11"))), 30);
  near(sum(months.filter((r) => r.date === "2026-11")), 30);
});

test("the current month counts only the days so far, today included", () => {
  const { daily, monthly: months } = subscriptionRows([monthly], new Date("2026-12-21T10:00:00Z"), same);
  near(sum(daily.filter((r) => r.date.startsWith("2026-12"))), (30 * 21) / 31);
  near(sum(months.filter((r) => r.date === "2026-12")), (30 * 21) / 31);
  assert.ok(!daily.some((r) => r.date > "2026-12-21"));
});

test("a yearly price is spread over 12 months", () => {
  const { monthly: months } = subscriptionRows([yearly], new Date("2026-12-21T10:00:00Z"), same);
  near(sum(months.filter((r) => r.date === "2026-11")), 99 / 12);
  assert.equal(months[0]!.project, "Unassigned");
});

test("nothing is counted before the start date or after the end date", () => {
  const s: Subscription = { ...monthly, since: "2026-11-16", until: "2026-12-05" };
  const { daily, monthly: months } = subscriptionRows([s], new Date("2026-12-21T10:00:00Z"), same);
  assert.equal(daily[0]!.date, "2026-11-16");
  assert.equal(daily.at(-1)!.date, "2026-12-05");
  near(sum(months.filter((r) => r.date === "2026-11")), 15);
  near(sum(months.filter((r) => r.date === "2026-12")), (30 * 5) / 31);
  assert.equal(months.length, 2);
});

test("a subscription that starts in the future adds nothing", () => {
  const { daily, monthly: months } = subscriptionRows(
    [{ ...monthly, since: "2027-01-01" }],
    new Date("2026-12-21T10:00:00Z"),
    same,
  );
  assert.equal(daily.length + months.length, 0);
});

test("the windows are bounded", () => {
  const { daily, monthly: months, dailyFrom } = subscriptionRows([monthly], new Date("2026-12-21T10:00:00Z"), same);
  assert.equal(daily.length, DAILY_DAYS);
  assert.equal(months.length, MONTHS);
  assert.equal(daily[0]!.date, dailyFrom);
  assert.equal(months[0]!.date, "2025-12");
});

test("an empty list adds no provider", () => {
  assert.equal(subscriptionSnapshot({ items: [] }, new Date(), same), null);
  const snap = subscriptionSnapshot({ items: [monthly] }, new Date("2026-12-21T10:00:00Z"), same);
  assert.equal(snap?.id, "subscriptions");
  assert.equal(snap?.status, "ok");
});

test("bad input is refused with a reason", () => {
  assert.match(String(validateSubscriptions("x")), /list/);
  assert.match(String(validateSubscriptions([{ ...monthly, name: " " }])), /name/);
  assert.match(String(validateSubscriptions([{ ...monthly, amount: 0 }])), /price/);
  assert.match(String(validateSubscriptions([{ ...monthly, amount: "30" }])), /price/);
  assert.match(String(validateSubscriptions([{ ...monthly, period: "week" }])), /per month/);
  assert.match(String(validateSubscriptions([{ ...monthly, since: "2026-02-30" }])), /start date/);
  assert.match(String(validateSubscriptions([{ ...monthly, until: "2024-01-01" }])), /before/);
  assert.match(String(validateSubscriptions(Array(51).fill(monthly))), /at most 50/);
});

test("good input is cleaned", () => {
  const out = validateSubscriptions([{ ...monthly, name: "  Apple   Developer ", amount: 99.004, until: "" }]);
  assert.ok(Array.isArray(out));
  assert.deepEqual(out[0], { ...monthly, name: "Apple Developer", amount: 99 });
});
