import { oauthAccess } from "../oauth";
import type { CostRow, Provider, ProviderResult } from "../types";
import { addDays, fetchJson, intVar, isoDay, money, startOfUtcDay } from "../util";

/**
 * Gemini API cost from the Cloud Billing export to BigQuery.
 *
 * Google has no API that returns Gemini spend directly. The billing export writes every
 * cost line to a BigQuery table; this provider queries that table with a service account
 * (roles: BigQuery Data Viewer on the export dataset, BigQuery Job User on its project).
 * Projects map to Google Cloud projects: the `project` label on the project when set,
 * otherwise the project ID.
 */

interface ServiceAccount {
  client_email: string;
  private_key: string;
  project_id: string;
  token_uri?: string;
}

interface BqField {
  name: string;
}
interface BqQueryResponse {
  jobComplete: boolean;
  jobReference: { projectId: string; jobId: string; location?: string };
  schema?: { fields: BqField[] };
  rows?: Array<{ f: Array<{ v: string | null }> }>;
  pageToken?: string;
  totalRows?: string;
}

function b64url(data: ArrayBuffer | Uint8Array | string): string {
  const bytes = typeof data === "string" ? new TextEncoder().encode(data) : new Uint8Array(data);
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function pemToPkcs8(pem: string): ArrayBuffer {
  const body = pem.replace(/-----[^-]+-----/g, "").replace(/\s+/g, "");
  const raw = atob(body);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out.buffer;
}

async function googleAccessToken(sa: ServiceAccount, scope: string): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const tokenUri = sa.token_uri ?? "https://oauth2.googleapis.com/token";
  const header = b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claims = b64url(JSON.stringify({ iss: sa.client_email, scope, aud: tokenUri, iat: now, exp: now + 3600 }));
  const key = await crypto.subtle.importKey(
    "pkcs8",
    pemToPkcs8(sa.private_key),
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(`${header}.${claims}`));
  const jwt = `${header}.${claims}.${b64url(sig)}`;
  const res = await fetchJson<{ access_token: string }>(
    tokenUri,
    {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: jwt }),
    },
    "Google OAuth",
  );
  return res.access_token;
}

/** `project.dataset.table`, letters, digits, dash, underscore only. */
const TABLE_RE = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_]+\.[A-Za-z0-9_]+$/;

const DEFAULT_GEMINI_SERVICES = "Gemini API|Generative Language API|Vertex AI";
const SETUP_SECRETS = ["GCP_SERVICE_ACCOUNT_JSON", "GCP_BILLING_TABLE"];
const EXPORT_DOCS = "https://cloud.google.com/billing/docs/how-to/export-data-bigquery";
const SHARED_NOTES = [
  "Read from the Cloud Billing export in BigQuery. The export holds data only from the day it was turned on.",
  "Google writes cost lines to the export several times a day; the newest day is often incomplete.",
  "Projects are Google Cloud projects: the `project` label when set, otherwise the project ID.",
];

interface GcpOptions {
  /** include: only the Gemini services; exclude: everything else, so the two never double count. */
  mode: "include" | "exclude";
  /** BigQuery expression used as the "service" column. */
  serviceColumn: string;
}

function gcpFetch(opts: GcpOptions): Provider["fetchCosts"] {
  return async (env, ctx): Promise<ProviderResult> => {
    // A service account key wins; otherwise the signed-in Google account.
    const sa = env.GCP_SERVICE_ACCOUNT_JSON ? (JSON.parse(env.GCP_SERVICE_ACCOUNT_JSON) as ServiceAccount) : null;
    const signin = sa && env.GCP_BILLING_TABLE ? null : await oauthAccess(env, "google");
    const table = (env.GCP_BILLING_TABLE ?? signin?.meta?.table ?? "").trim().replace(/`/g, "");
    if (!TABLE_RE.test(table)) throw new Error("GCP_BILLING_TABLE must look like project.dataset.table");
    const services = env.GEMINI_SERVICES || DEFAULT_GEMINI_SERVICES;
    const today = startOfUtcDay(ctx.now);
    const from = isoDay(addDays(today, -intVar(env.HISTORY_DAYS, 365)));

    const query = `
      SELECT
        FORMAT_DATE('%F', DATE(usage_start_time)) AS day,
        project.id AS project_id,
        IFNULL((SELECT value FROM UNNEST(project.labels) WHERE key = 'project' LIMIT 1), '') AS project_label,
        ${opts.serviceColumn} AS sku,
        SUM(cost) AS gross,
        SUM(cost) + SUM(IFNULL((SELECT SUM(c.amount) FROM UNNEST(credits) AS c), 0)) AS net
      FROM \`${table}\`
      WHERE DATE(_PARTITIONTIME) >= DATE_SUB(@from_day, INTERVAL 2 DAY)
        AND DATE(usage_start_time) >= @from_day
        AND ${opts.mode === "include" ? "" : "NOT "}REGEXP_CONTAINS(service.description, @services)
      GROUP BY day, project_id, project_label, sku
      HAVING gross != 0 OR net != 0`;

    const token = signin
      ? signin.accessToken
      : await googleAccessToken(sa!, "https://www.googleapis.com/auth/bigquery.readonly");
    // The query job runs in the service account's project, or with sign-in in the table's project.
    const jobProject = sa && !signin ? sa.project_id : table.split(".")[0]!;
    const auth = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };
    let res = await fetchJson<BqQueryResponse>(
      `https://bigquery.googleapis.com/bigquery/v2/projects/${encodeURIComponent(jobProject)}/queries`,
      {
        method: "POST",
        headers: auth,
        body: JSON.stringify({
          query,
          useLegacySql: false,
          parameterMode: "NAMED",
          timeoutMs: 25_000,
          maxResults: 10_000,
          queryParameters: [
            { name: "from_day", parameterType: { type: "DATE" }, parameterValue: { value: from } },
            { name: "services", parameterType: { type: "STRING" }, parameterValue: { value: services } },
          ],
        }),
      },
      "BigQuery query",
    );

    const rows: NonNullable<BqQueryResponse["rows"]> = [];
    const { projectId, jobId, location } = res.jobReference;
    for (let i = 0; i < 30; i++) {
      if (res.jobComplete) rows.push(...(res.rows ?? []));
      if (res.jobComplete && !res.pageToken) break;
      const url = new URL(
        `https://bigquery.googleapis.com/bigquery/v2/projects/${encodeURIComponent(projectId)}/queries/${encodeURIComponent(jobId)}`,
      );
      if (location) url.searchParams.set("location", location);
      url.searchParams.set("timeoutMs", "20000");
      url.searchParams.set("maxResults", "10000");
      if (res.jobComplete && res.pageToken) url.searchParams.set("pageToken", res.pageToken);
      res = await fetchJson<BqQueryResponse>(url.toString(), { headers: auth }, "BigQuery results");
    }

    const daily: CostRow[] = rows.map((r) => {
      const [day, projectId_, label, sku, gross, net] = r.f.map((c) => c.v);
      return {
        date: day ?? "",
        project: ctx.project(label || projectId_ || ""),
        service: sku ?? "Other",
        gross: money(Number.parseFloat(gross ?? "0")),
        net: money(Number.parseFloat(net ?? "0")),
      };
    });

    return { daily, dailyFrom: from };
  };
}

export const geminiProvider: Provider = {
  id: "gemini",
  name: "Gemini API",
  category: "ai",
  schedule: "frequent",
  oauth: "google",
  setup: {
    secrets: SETUP_SECRETS,
    optional: ["GEMINI_SERVICES"],
    hint: "Turn on Cloud Billing export to BigQuery, then store a read-only service account key and the export table ID as Worker secrets.",
    docs: EXPORT_DOCS,
  },
  notes: [
    ...SHARED_NOTES,
    "Free-tier Gemini usage (AI Studio keys without billing) costs nothing and does not appear.",
  ],
  fetchCosts: gcpFetch({ mode: "include", serviceColumn: "sku.description" }),
};

export const googleCloudProvider: Provider = {
  id: "gcp",
  name: "Google Cloud",
  category: "cloud",
  schedule: "frequent",
  oauth: "google",
  setup: {
    secrets: SETUP_SECRETS,
    optional: ["GEMINI_SERVICES"],
    hint: "Uses the same BigQuery billing export and service account as the Gemini API card.",
    docs: EXPORT_DOCS,
  },
  notes: [
    ...SHARED_NOTES,
    "Shows every Google Cloud service except the Gemini services, which have their own card, so nothing is counted twice.",
  ],
  fetchCosts: gcpFetch({ mode: "exclude", serviceColumn: "service.description" }),
};
