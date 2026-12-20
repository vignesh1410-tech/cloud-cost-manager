import { AwsClient } from "aws4fetch";
import type { CostRow, FetchContext, Provider, ProviderResult } from "../types";
import { addDays, intVar, isoDay, money, startOfUtcDay, startOfUtcMonth } from "../util";

/**
 * AWS Cost Explorer. Every request costs $0.01, so this provider runs on its own cron
 * (twice a day) and makes four requests per run, plus one per extra page.
 */

const CE_ENDPOINT = "https://ce.us-east-1.amazonaws.com/";

interface CeGroup {
  Keys: string[];
  Metrics: Record<string, { Amount: string; Unit: string }>;
}
interface CeResult {
  TimePeriod: { Start: string; End: string };
  Groups: CeGroup[];
  Total?: Record<string, { Amount: string; Unit: string }>;
}
interface CeResponse {
  ResultsByTime: CeResult[];
  NextPageToken?: string;
}

type Granularity = "DAILY" | "MONTHLY";

const CREDIT_TYPES = { Dimensions: { Key: "RECORD_TYPE", Values: ["Credit", "Refund"] } };
const USAGE_ONLY = { Not: CREDIT_TYPES };
const CREDITS_ONLY = CREDIT_TYPES;
/** Credits carry no Project tag, so they get their own line instead of a negative "Unassigned". */
export const CREDITS_PROJECT = "Credits and refunds";

async function getCostAndUsage(
  client: AwsClient,
  tagKey: string,
  granularity: Granularity,
  start: string,
  end: string,
  filter: typeof USAGE_ONLY | typeof CREDITS_ONLY,
): Promise<CeResult[]> {
  const results: CeResult[] = [];
  let token: string | undefined;
  do {
    const body: Record<string, unknown> = {
      TimePeriod: { Start: start, End: end },
      Granularity: granularity,
      Metrics: ["UnblendedCost"],
      GroupBy: [
        { Type: "TAG", Key: tagKey },
        { Type: "DIMENSION", Key: "SERVICE" },
      ],
      Filter: filter,
    };
    if (token) body.NextPageToken = token;
    const res = await client.fetch(CE_ENDPOINT, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-amz-json-1.1",
        "X-Amz-Target": "AWSInsightsIndexService.GetCostAndUsage",
      },
      body: JSON.stringify(body),
    });
    const text = await res.text();
    if (!res.ok) {
      let message = text.slice(0, 300);
      try {
        const err = JSON.parse(text) as { message?: string; Message?: string; __type?: string };
        message = `${err.__type ?? "Error"}: ${err.message ?? err.Message ?? ""}`;
      } catch {
        /* keep raw */
      }
      throw new Error(`Cost Explorer HTTP ${res.status}: ${message}`);
    }
    const data = JSON.parse(text) as CeResponse;
    results.push(...data.ResultsByTime);
    token = data.NextPageToken;
  } while (token);
  return results;
}

function toRows(
  usage: CeResult[],
  credits: CeResult[],
  tagKey: string,
  granularity: Granularity,
  ctx: FetchContext,
): CostRow[] {
  const rows = new Map<string, CostRow>();
  const add = (results: CeResult[], isCredit: boolean) => {
    for (const period of results) {
      const date = granularity === "DAILY" ? period.TimePeriod.Start : period.TimePeriod.Start.slice(0, 7);
      for (const g of period.Groups) {
        const [tag = "", service = "Other"] = g.Keys;
        const amount = Number.parseFloat(g.Metrics.UnblendedCost?.Amount ?? "0");
        if (!Number.isFinite(amount) || amount === 0) continue;
        // Tag keys come back as "Project$value"; "Project$" means untagged.
        const raw = tag.startsWith(`${tagKey}$`) ? tag.slice(tagKey.length + 1) : tag;
        const project = isCredit && !raw ? CREDITS_PROJECT : ctx.project(raw);
        const key = `${date}|${project}|${service}`;
        const row = rows.get(key) ?? { date, project, service, gross: 0, net: 0 };
        if (!isCredit) row.gross += amount;
        row.net += amount;
        rows.set(key, row);
      }
    }
  };
  add(usage, false);
  add(credits, true);
  return [...rows.values()].map((r) => ({ ...r, gross: money(r.gross), net: money(r.net) }));
}

export const awsProvider: Provider = {
  id: "aws",
  name: "AWS",
  schedule: "aws",
  setup: {
    secrets: ["AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY"],
    hint: "Create an IAM user with only ce:Get* and ce:List*, then store its access key as two Worker secrets.",
    docs: "https://docs.aws.amazon.com/cost-management/latest/userguide/ce-api.html",
  },
  notes: [
    "Per-project cost uses the Project cost allocation tag. AWS tracks tag costs only from the day the tag was activated.",
    "Before credits excludes the Credit and Refund record types. After credits is what AWS bills. Credits carry no Project tag, so they show as their own line.",
    "Cost Explorer data lags by up to 24 hours. Refreshed twice a day ($0.01 per API request).",
  ],
  isConfigured(env) {
    return Boolean(env.AWS_ACCESS_KEY_ID && env.AWS_SECRET_ACCESS_KEY);
  },
  async fetchCosts(env, ctx): Promise<ProviderResult> {
    const client = new AwsClient({
      accessKeyId: env.AWS_ACCESS_KEY_ID!,
      secretAccessKey: env.AWS_SECRET_ACCESS_KEY!,
      service: "ce",
      region: "us-east-1",
    });
    const tagKey = env.AWS_PROJECT_TAG || "Project";
    const today = startOfUtcDay(ctx.now);
    const end = isoDay(addDays(today, 1)); // End is exclusive; include today.
    const dailyFrom = isoDay(addDays(today, -intVar(env.AWS_DAILY_DAYS, 92)));
    const monthlyFrom = isoDay(startOfUtcMonth(today, -12));

    const [dUsage, dCredits, mUsage, mCredits] = await Promise.all([
      getCostAndUsage(client, tagKey, "DAILY", dailyFrom, end, USAGE_ONLY),
      getCostAndUsage(client, tagKey, "DAILY", dailyFrom, end, CREDITS_ONLY),
      getCostAndUsage(client, tagKey, "MONTHLY", monthlyFrom, end, USAGE_ONLY),
      getCostAndUsage(client, tagKey, "MONTHLY", monthlyFrom, end, CREDITS_ONLY),
    ]);

    return {
      daily: toRows(dUsage, dCredits, tagKey, "DAILY", ctx),
      dailyFrom,
      monthly: toRows(mUsage, mCredits, tagKey, "MONTHLY", ctx),
    };
  },
};

// Exported for tests.
export const _internal = { toRows };
