# Cloud Cost Manager

A private dashboard that shows what each cloud and AI API provider costs, broken down per project.
It runs as one Cloudflare Worker with static assets on a `*.workers.dev` address.

Providers in v1:

| Provider | Source | Project = | Refresh |
|---|---|---|---|
| AWS | Cost Explorer `GetCostAndUsage`, grouped by the `Project` cost allocation tag and by service | value of the `Project` tag | twice a day |
| Claude API | Admin API, `GET /v1/organizations/analytics/cost`, by workspace and model | workspace name | every 3 hours |
| Gemini API | Cloud Billing export in BigQuery | `project` label on the Google Cloud project, else the project ID | every 3 hours |
| ElevenLabs | `GET /v1/user/subscription` and `GET /v1/usage/character-stats`, by API key | API key name | every 3 hours |

The dashboard shows month-to-date spend, a run-rate forecast, a card per provider (projects, then
services inside each project), a stacked chart over time with a date range picker, and a project-by-provider
table. Every amount can be shown before or after credits.

## How it works

```
Cron Triggers ──► Worker scheduled() ──► provider APIs ──► KV (one snapshot per provider)
Browser ──► Worker fetch() ──► sign-in check ──► /api/data reads KV ──► dashboard (public/)
```

- Provider responses are cached in Workers KV. Page loads never call a provider.
- AWS Cost Explorer costs $0.01 per request. One AWS refresh makes 4 requests (daily and monthly,
  before and after credits), plus one per extra page: about $2.50 a month at two refreshes a day.
- The **Refresh** button re-fetches the free providers, at most once every 5 minutes. It re-fetches AWS
  only when the AWS data is older than 11 hours.
- A provider without its secrets shows a "Not connected" card with the commands to connect it.
- A failed refresh keeps the last good data and shows the error on the card.

## Security

The repository is public. It holds no keys, account data or cost data.

- All credentials are Worker secrets (`wrangler secret put`). They are never in `wrangler.jsonc`,
  in `.dev.vars` (ignored by git) or in the repository.
- The Worker runs before every asset (`run_worker_first`), so nothing but the sign-in page, its
  stylesheet and the icon is served without a session.
- With no sign-in method configured, every request gets a 503 page (fail closed).
- AWS access uses a dedicated IAM user whose only permissions are `ce:Get*` and `ce:List*`.
- Responses carry a strict Content Security Policy, `X-Frame-Options: DENY`, `no-store` caching and
  `noindex`.

### Sign-in

Two modes. The Worker uses the first one that is configured.

1. **Cloudflare Access** (recommended when available). Enable Zero Trust (free plan) in the Cloudflare
   dashboard, then on the Worker go to *Settings › Domains & Routes › workers.dev* and turn on
   Cloudflare Access, allowing only your email. Copy the application's AUD tag and set:

   ```sh
   npx wrangler secret put ACCESS_TEAM_DOMAIN   # https://<team>.cloudflareaccess.com
   npx wrangler secret put ACCESS_AUD           # the Access application's AUD tag
   ```

   The Worker then verifies the Access JWT on every request, so the workers.dev address cannot be
   reached around Access.

2. **Password**. A single password and a signing key for the session cookie (HttpOnly, Secure,
   SameSite=Strict, 7 days). Sign-in attempts are limited to 8 per 15 minutes per IP address.

   ```sh
   npx wrangler secret put DASHBOARD_PASSWORD
   npx wrangler secret put SESSION_SECRET       # any long random string; changing it signs everyone out
   ```

## Setup

Requirements: Node 20+, a Cloudflare account, `npx wrangler login`.

```sh
npm install
npx wrangler kv namespace create CACHE     # put the id in wrangler.jsonc
npx wrangler deploy
```

Then set the sign-in secrets above and the secrets of each provider you use.

### AWS

1. Activate the `Project` tag as a cost allocation tag (Billing › Cost allocation tags). AWS reports
   tag costs only from the activation date onward. Resources without the tag show as *Unassigned*.
2. Create a read-only IAM user:

   ```sh
   aws iam create-user --user-name cloud-cost-manager-readonly
   aws iam put-user-policy --user-name cloud-cost-manager-readonly --policy-name CostExplorerReadOnly \
     --policy-document '{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Action":["ce:Get*","ce:List*"],"Resource":"*"}]}'
   aws iam create-access-key --user-name cloud-cost-manager-readonly
   ```

3. Store the key:

   ```sh
   npx wrangler secret put AWS_ACCESS_KEY_ID
   npx wrangler secret put AWS_SECRET_ACCESS_KEY
   ```

"Before credits" excludes the `Credit` and `Refund` record types. "After credits" is what AWS bills.

### Claude API (Anthropic)

Needs an **Admin API key** (`sk-ant-admin…`), created by an organization admin in Claude Console under
*Settings › Admin keys*. A normal API key does not work. Individual Console accounts must first create an
organization.

```sh
npx wrangler secret put ANTHROPIC_ADMIN_KEY
```

Projects are workspaces: name each workspace after its project. Usage in the Default workspace shows as
*Unassigned*. Amounts are after discounts and before prepaid credits. Anthropic refreshes cost data within
about 4 hours (up to 24). The API has no data before 2026-01-01.

### Gemini API

Google has no API that returns Gemini spend directly. The practical source is the **Cloud Billing export
to BigQuery**:

1. In the Google Cloud console, *Billing › Billing export*, turn on **Standard usage cost** export to a
   BigQuery dataset. The table is named `gcp_billing_export_v1_<BILLING_ACCOUNT_ID>`.
2. Create a service account with **BigQuery Data Viewer** on that dataset and **BigQuery Job User** on its
   project, and create a JSON key.
3. Store both:

   ```sh
   npx wrangler secret put GCP_SERVICE_ACCOUNT_JSON   # paste the whole JSON key
   npx wrangler secret put GCP_BILLING_TABLE          # project.dataset.gcp_billing_export_v1_XXXXXX
   ```

Limits, stated plainly:

- The export holds data only from the day it is turned on. Earlier spend is not available.
- Google writes cost lines several times a day; the newest day is usually incomplete.
- Free-tier Gemini usage (AI Studio keys without billing) costs nothing and does not appear.
- By default the query keeps services matching `Gemini API|Generative Language API|Vertex AI`. Override
  with the optional `GEMINI_SERVICES` secret (a BigQuery regular expression).
- Each refresh runs one small query. It stays within the BigQuery free tier (1 TB of queries a month) for
  normal billing-export sizes.

Projects map to Google Cloud projects. Add a `project` label to each Google Cloud project to group several
under one name.

### ElevenLabs

```sh
npx wrangler secret put ELEVENLABS_API_KEY           # key with User read access
npx wrangler secret put ELEVENLABS_PLAN_PRICE_USD    # e.g. 22 for the Creator plan
```

ElevenLabs bills a flat monthly plan with a credit allowance. The dashboard values each credit at
plan price ÷ credit allowance, so the cost shown is the share of the plan used. The current plan's rate is
applied to all history. Projects are API key names: create one key per project and name it after the project.

### Project names across providers

Project names are matched across providers after removing case and punctuation, so `PenaltyPro`,
`penalty-pro` and `Penalty Pro` are one project. Names are shown in title case with spaces. To map other
keys to a project, set the optional `PROJECT_ALIASES` secret to a JSON object:

```sh
npx wrangler secret put PROJECT_ALIASES   # {"my-gcp-project-123": "Penalty Pro", "ri-prod": "Race Insight"}
```

## Deploys

A push to `main` deploys through **Workers Builds** (Cloudflare's Git integration, set up once in the
Cloudflare dashboard: *Workers & Pages › cloud-cost-manager › Settings › Builds › Connect*). Build command:
none; deploy command: `npx wrangler deploy`. Secrets are not part of the build; they stay on the Worker.

Manual deploy: `npx wrangler deploy`.

## Local development

```sh
cp .dev.vars.example .dev.vars   # fill in a local password and session secret
npx wrangler dev
```

Local KV starts empty. To test the scheduled refresh locally, run `npx wrangler dev --test-scheduled`
and open `http://localhost:8787/__scheduled?cron=0+*/3+*+*+*` (needs provider secrets in `.dev.vars`).

## Adding a provider

1. Create `src/providers/<name>.ts` that implements `Provider` from `src/types.ts`. `fetchCosts` returns
   daily `CostRow`s (`date`, `project`, `service`, `gross`, `net`) and optional monthly rows.
2. Add it to `PROVIDERS` in `src/providers/index.ts` and its secrets to `src/secrets.d.ts`.
3. Add a series colour `--s-<id>` for light and dark mode in `public/styles.css` (next categorical slot).
4. Document its secrets here.

## Project layout

```
src/index.ts             routes, sign-in check, cron handler
src/auth.ts              Cloudflare Access JWT check and password sessions
src/store.ts             KV snapshots, refresh logic
src/providers/*.ts       one module per provider
public/                  dashboard (HTML, CSS, JS; no build step)
wrangler.jsonc           Worker, KV, cron and asset config
```
