# Cloud Cost Manager

A private dashboard that shows what each cloud and AI API provider costs, broken down per project.
It runs as one Cloudflare Worker with static assets on a `*.workers.dev` address.
Each person runs their own copy in their own Cloudflare account: see [Run your own copy](#run-your-own-copy).

Supported providers (17). Each one is switched on or off on the **Settings** page and stays "Not connected"
until its secrets are set.

| Provider | Source | Project = | Refresh |
|---|---|---|---|
| AWS | Cost Explorer `GetCostAndUsage`, by a Cost Category (`AWS_COST_CATEGORY`, default `Product`) or the `Project` tag, and service | category value or tag | 12 h |
| Google Cloud | Cloud Billing export in BigQuery, all services except Gemini | `project` label, else project ID | 3 h |
| Azure | Cost Management Query API (actual cost), one subscription | `Project` tag | 12 h |
| Cloudflare | Billable usage API (pay-as-you-go), current billing period | zone name | 3 h |
| DigitalOcean | Invoices and the invoice preview (monthly only) | DigitalOcean project | 3 h |
| Akamai Cloud (Linode) | Invoice items and uninvoiced balance (monthly only) | one project | 3 h |
| Claude API | Admin API `GET /v1/organizations/analytics/cost`, by workspace and model | workspace | 3 h |
| OpenAI API | Admin API `GET /v1/organization/costs`, by project and line item | OpenAI project | 3 h |
| Gemini API | Cloud Billing export in BigQuery, Gemini services only | `project` label, else project ID | 3 h |
| OpenRouter | `GET /api/v1/activity` (last 30 days only) and `/credits` | one project | 3 h |
| ElevenLabs | Subscription and character stats, by API key | API key name | 3 h |
| Deepgram | Billing breakdown, by line item | Deepgram project | 3 h |
| Together AI | Organization billing usage, by product | Together project ID | 3 h |
| Vercel | Billing charges API (FOCUS) | Vercel project | 3 h |
| GitHub | Enhanced billing usage (Actions, Packages, Codespaces, Copilot, storage) | repository | 3 h |
| MongoDB Atlas | Pending and recent invoices, line items | Atlas project | 3 h |
| Twilio | Usage Records, daily `totalprice` plus top-level products | one project | 3 h |

**Checked and left out, because they have no API that reports cost** (as of December 2026): Netlify,
Render, Fly.io, Hetzner Cloud (list prices only), Cohere, Perplexity (API spend), Replicate and AssemblyAI.
Supabase and Groq report usage units only, without money. Mistral reports cost only on Enterprise plans,
monthly. xAI and Fireworks AI have billing APIs whose amount fields could not be confirmed in their docs;
they can be added once tested against a real account.

Pages, all behind the same sign-in:

- **Dashboard** (`/`): month-to-date spend, a run-rate forecast, a card per provider (projects, then
  services), a stacked chart over time with a date range picker, and a project-by-provider table.
- **Projects** (`/projects`): a card per project with its month-to-date cost, forecast and last month, split
  by provider and then by service, and a chart of cost over time by project.
- **Guide** (`/guide`): how it works, what stays private, step-by-step connection guides with what each
  provider's billing API costs, and how to connect an AI assistant.
- **Settings** (`/settings`): switch providers on or off, see which secrets are set, edit shared-cost rules,
  and manage the history kept in this browser.

Every amount can be shown before or after credits.

## How it works

```
Cron (every 10 min) ──► Worker scheduled() ──► one due provider's API ──► KV (one snapshot per provider)
Browser ──► Worker fetch() ──► sign-in check ──► /api/data reads KV ──► dashboard (public/)
```

- Provider responses are cached in Workers KV. Page loads never call a provider.
- AWS Cost Explorer costs $0.01 per request. One AWS refresh makes 4 requests (daily and monthly,
  before and after credits), plus one per extra page: about $2.50 a month at two refreshes a day.
- Every 10 minutes the cron refreshes the **one** provider that has waited longest, if any is due: most
  providers every 3 hours, AWS and Azure every 12 hours. One provider per run keeps each invocation under
  the Workers Free plan's limit of 50 outgoing requests (some providers need about 15). A run with nothing
  due reads KV and makes no provider calls.
- The **Refresh** button asks the Worker which providers may be fetched now, then refreshes them one
  request at a time. A provider is fetched again by hand at most every 5 minutes; AWS and Azure only when
  their data is older than 11 hours.
- **Settings** (`/settings`, behind the same sign-in) switches each provider on or off. The state is stored
  in KV. A switched-off provider is hidden from the dashboard and never called. The page lists each
  provider's secrets and whether each is set; it never shows or accepts a value.
- Providers that bill by month (DigitalOcean, Linode) count in month-to-date, the cards and 12-month views;
  daily chart ranges leave them out and say so.
- **Shared costs**: rules in Settings split one project's cost (for example Unassigned) across other projects,
  by fixed percents or in proportion to each project's own spend that month. Rules are stored in KV and
  applied in the browser; the stored provider data does not change, and the pages can show costs unsplit.
- **History in this browser**: some providers return only recent data (OpenRouter 30 days, Cloudflare the
  current billing period, AWS daily 92 days). Each page load stores what it received in the browser's
  `localStorage` (up to about two years) and fills in older days on later visits. It never leaves the browser;
  Settings can turn it off, download it as JSON or delete it.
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
  `noindex`. The pages load nothing from other sites (no analytics, fonts, scripts or images from elsewhere),
  and `connect-src 'self'` stops any script from sending data to another site.
- The only outgoing calls are from the Worker to the providers you connect.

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

## Run your own copy

This is self-hosted: each person runs their own copy in their own Cloudflare account. The repository
holds only code. Your keys, cost data, password and MCP token live in your account (Worker secrets and
Workers KV) and in your browser, never here and never with anyone else's copy. The Workers Free plan is
enough.

Requirements: Node 20+, a Cloudflare account, `npx wrangler login`.

1. Fork or clone this repository, then `npm install`.
2. Create your own KV namespace and use its ID:

   ```sh
   npx wrangler kv namespace create CACHE
   ```

   Replace the `id` under `kv_namespaces` in `wrangler.jsonc` with the ID it prints. The ID in this
   repository belongs to the original author's account and will not work in yours (it is not a secret).
3. Deploy: `npx wrangler deploy`. Until a sign-in method is set, every page answers 503.
4. Set the sign-in secrets (see Sign-in above):

   ```sh
   npx wrangler secret put DASHBOARD_PASSWORD
   npx wrangler secret put SESSION_SECRET      # a long random string, e.g. openssl rand -hex 32
   ```

5. Set the secrets of each provider you use (see below, or the Guide page on your site).
6. Optional: connect your fork to Workers Builds so a push to `main` deploys (see Deploys), and set
   `MCP_TOKEN` to chat with your costs from an AI assistant (see AI assistants).

The first refresh of each connected provider runs within 10 minutes.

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

**Grouping.** With `AWS_COST_CATEGORY` set in `wrangler.jsonc` (this deployment: `Product`), projects are the
values of that AWS Cost Category, whose rules can match tags, regions and services; costs no rule matches go to
the category's default value (here *Shared*). Remove the variable to group by the `AWS_PROJECT_TAG` tag instead.
Credits always show as their own *Credits and refunds* line. A new or changed category can take up to 24 hours
to recompute history, so figures may shift during that time. `ce:GetCostAndUsage` (in `ce:Get*`) covers
cost-category grouping; the IAM user needs nothing more.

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

### Other providers

Set the secrets with `npx wrangler secret put <NAME>`. The Settings page shows the same list and a hint for
each provider. Use read-only or billing-only credentials wherever the provider offers them.

| Provider | Secrets | Credential to create |
|---|---|---|
| Azure | `AZURE_TENANT_ID`, `AZURE_CLIENT_ID`, `AZURE_CLIENT_SECRET`, `AZURE_SUBSCRIPTION_ID` | app registration with **Cost Management Reader** on the subscription |
| Cloudflare | `CLOUDFLARE_BILLING_TOKEN`, `CLOUDFLARE_ACCOUNT_ID` | API token with **Billing Read** |
| DigitalOcean | `DIGITALOCEAN_TOKEN` | personal access token with billing read scope |
| Akamai Cloud (Linode) | `LINODE_TOKEN` (optional `LINODE_PROJECT`) | personal access token, **Account read-only** |
| OpenAI API | `OPENAI_ADMIN_KEY` | Admin key (organization settings); project keys do not work |
| OpenRouter | `OPENROUTER_MANAGEMENT_KEY` (optional `OPENROUTER_PROJECT`) | management key; normal API keys cannot read activity |
| Deepgram | `DEEPGRAM_API_KEY` | key with billing access (Owner or Admin) |
| Together AI | `TOGETHER_ORG_API_KEY` | organization-scoped key; project keys get 403 |
| Vercel | `VERCEL_TOKEN`, `VERCEL_TEAM_ID` | token of a member with the Billing or Viewer role |
| GitHub | `GITHUB_BILLING_TOKEN` and `GITHUB_BILLING_USER` or `GITHUB_BILLING_ORG` | fine-grained token: Plan read (user) or Administration read (organization) |
| MongoDB Atlas | `ATLAS_CLIENT_ID`, `ATLAS_CLIENT_SECRET`, `ATLAS_ORG_ID` | organization service account with **Organization Billing Viewer** |
| Twilio | `TWILIO_ACCOUNT_SID`, `TWILIO_API_KEY_SID`, `TWILIO_API_KEY_SECRET` (optional `TWILIO_PROJECT`) | Standard API key |

Limits worth knowing:

- **Azure**: amounts are in the subscription's billing currency and are not converted; the card says so when
  that is not US dollars. Microsoft asks for at most one query a day per scope, so Azure refreshes every 12 hours.
- **Cloudflare**: the current billing period only; fixed plan fees are not included.
- **DigitalOcean, Linode**: whole months only. Linode's current month is one total (network transfer excluded).
- **OpenRouter**: the API keeps the last 30 completed days only.
- **GitHub**: metered usage only; fixed seat prices are not included.
- **Twilio, OpenRouter, Linode**: the whole account is one project, named by the optional `*_PROJECT` value.
- **Together AI**: projects are IDs; name them with `PROJECT_ALIASES`.

### Project names across providers

Project names are matched across providers after removing case and punctuation, so `PenaltyPro`,
`penalty-pro` and `Penalty Pro` are one project. Names are shown in title case with spaces. To map other
keys to a project, set the optional `PROJECT_ALIASES` secret to a JSON object:

```sh
npx wrangler secret put PROJECT_ALIASES   # {"my-gcp-project-123": "Penalty Pro", "ri-prod": "Race Insight"}
```

### Subscriptions with no billing API

Some costs have no API to read: a developer membership, a domain, a fixed monthly plan. Add them on
Settings › Subscriptions with a name, a project, a price in USD, per month or per year, and a start date
(and an end date once cancelled). They show as the "Subscriptions" provider on the dashboard, the Projects
page and the MCP tools. A yearly price is spread evenly over its 12 months. The list is stored in Workers
KV (`settings:subscriptions`), like the shared-cost rules; it is never part of the repo.

## Sign in instead of a key

GitHub, Azure, Google Cloud (and Gemini API, through the same export), DigitalOcean and Linode can be connected
by signing in with the account instead of storing an API key. Register an OAuth app with the provider once, store
its client ID and secret, then press **Sign in with …** in Settings. The Guide page lists the steps and the
callback URL for each (`https://<your-worker>/oauth/callback/<provider>`).

| Provider | App to register | Access asked for | Secrets |
|---|---|---|---|
| GitHub | GitHub App | Account permission Plan: read (Administration: read for an org) | `GITHUB_OAUTH_CLIENT_ID`, `GITHUB_OAUTH_CLIENT_SECRET` |
| Azure | Entra app registration (Web) | `user_impersonation` on Azure Service Management | `AZURE_OAUTH_CLIENT_ID`, `AZURE_OAUTH_CLIENT_SECRET`, `AZURE_TENANT_ID` |
| Google | OAuth client (Web), Personal user type | `bigquery.readonly` | `GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET` |
| DigitalOcean | OAuth application | `billing:read` | `DIGITALOCEAN_OAUTH_CLIENT_ID`, `DIGITALOCEAN_OAUTH_CLIENT_SECRET` |
| Linode | OAuth app (not public) | `account:read_only` | `LINODE_OAUTH_CLIENT_ID`, `LINODE_OAUTH_CLIENT_SECRET` |

- The flow is the authorization code flow with PKCE. Only a signed-in owner can start it; the callback checks
  a single-use state (10 minutes) and a nonce cookie from the same browser.
- Tokens are stored in KV, encrypted with AES-GCM under a key derived from `SESSION_SECRET`. Changing
  `SESSION_SECRET` makes them unreadable, so sign in again after rotating it. Settings shows only whether a
  provider is signed in and an account label.
- Access tokens are refreshed automatically. GitHub sign-ins last 6 months without use, Microsoft 90 days,
  DigitalOcean and Linode as long as they are refreshed; Google's Personal user type does not expire after 7 days.
- An API key, when set, is used instead of the sign-in. **Sign out** revokes the token at Google and DigitalOcean,
  deletes it here, and deletes the costs read with it. Revoke GitHub, Microsoft and Linode sign-ins in the
  provider's own settings too.
- For Google, sign-in finds the billing export table by itself (or uses `GCP_BILLING_TABLE`). For Azure, it uses
  the first enabled subscription (or `AZURE_SUBSCRIPTION_ID`).

## AI assistants (MCP)

The Worker serves a read-only MCP server at `/mcp` (Streamable HTTP, JSON responses, no sessions). It is
off until you set a token:

```sh
openssl rand -hex 32                 # make a token
npx wrangler secret put MCP_TOKEN    # paste it
claude mcp add --transport http cost-manager https://<your-worker>.workers.dev/mcp \
  --header "Authorization: Bearer <token>"
```

Tools: `list_providers`, `get_summary` (month to date, forecast, last month, by provider and project) and
`get_costs` (any range up to 400 days, grouped by up to two of provider, project, service, day, month). They
read the KV snapshots only: no provider calls, no settings changes, no keys. Shared-cost rules are not applied.
Requests from a browser with another origin are refused, and eight wrong tokens from one address block it for
15 minutes. What an assistant reads is processed by that assistant's provider. Delete the secret to turn it off.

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

Run the type check and the unit tests before pushing:

```sh
npm run check
```

Local KV starts empty. To test the scheduled refresh locally, run `npx wrangler dev --test-scheduled`
and open `http://localhost:8787/__scheduled?cron=*/10+*+*+*+*` (needs provider secrets in `.dev.vars`).

## Adding a provider

1. Create `src/providers/<name>.ts` that implements `Provider` from `src/types.ts`. `fetchCosts` returns
   daily `CostRow`s (`date`, `project`, `service`, `gross`, `net`), or monthly rows with `monthlyOnly: true`.
   Read secrets with `secretValue(env, "NAME")` and list them in `setup.secrets` (required) and
   `setup.optional`. Keep one refresh under about 40 outgoing requests (Free plan limit: 50).
2. Add it to `PROVIDERS` in `src/providers/index.ts`, in its category. Colours follow connected providers
   in that order (six categorical slots, then "Other").
3. Add its steps, billing-API cost and data delay to `src/guides.ts`, and document its secrets here.

## Project layout

```
src/index.ts             routes, sign-in check, cron handler
src/auth.ts              Cloudflare Access JWT check and password sessions
src/store.ts             KV snapshots, refresh schedule (dueProviders)
src/allocation.ts        shared-cost rules (KV), validation
src/guides.ts            connection steps and billing-API cost per provider (Guide page)
src/mcp.ts               read-only MCP server at /mcp
src/oauth.ts             "Sign in with <provider>": OAuth flow, encrypted token storage, refresh
src/settings.ts          provider on/off switches (KV), secret checks
src/subscriptions.ts     typed-in subscriptions (KV) and their cost rows
src/providers/*.ts       one module per provider
public/                  dashboard, projects, guide and settings pages (HTML, CSS, JS; no build step)
public/history.js        history kept in the browser's localStorage
test/*.test.ts           unit tests (node --test)
wrangler.jsonc           Worker, KV, cron and asset config
```
