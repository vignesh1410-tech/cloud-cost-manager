import type { OAuthGroup } from "./oauth";
/**
 * Step-by-step connection guides, shown on the Guide page. Kept apart from the provider modules
 * so the modules stay about fetching data. Each guide says what the billing API itself costs,
 * because some providers charge per call.
 */

export interface Guide {
  /** Numbered steps, in order. Plain text. */
  steps: string[];
  /** What it costs to read cost data from this provider. */
  checkCost: string;
  /** How old the newest data usually is. */
  delay: string;
}

const PUT = (names: string) => `Run in the project folder, one at a time: ${names}`;

export const GUIDES: Record<string, Guide> = {
  aws: {
    steps: [
      "In the AWS Billing console, open Cost allocation tags and activate your project tag (default name: Project). Tag values appear in Cost Explorer within 24 hours, for usage from that point on.",
      "Optional: create a Cost Category (for example Product) whose rules map tags, regions and services to projects, and set AWS_COST_CATEGORY to its name in wrangler.jsonc. Costs no rule matches go to the category's default value.",
      "In IAM, create a user for this dashboard only, with no console access and one inline policy that allows ce:Get* and ce:List* on all resources. Nothing else.",
      "Create an access key for that user (use case: application running outside AWS).",
      PUT("npx wrangler secret put AWS_ACCESS_KEY_ID, then npx wrangler secret put AWS_SECRET_ACCESS_KEY."),
    ],
    checkCost:
      "Cost Explorer charges $0.01 per API request. One refresh makes 4 requests and the dashboard refreshes AWS every 12 hours: about $2.40 a month. A manual refresh skips AWS when its data is less than 11 hours old.",
    delay: "Up to 24 hours.",
  },
  gcp: {
    steps: [
      "In the Google Cloud console, open Billing › Billing export and turn on Standard usage cost export to a BigQuery dataset.",
      "Create a service account. Give it BigQuery Data Viewer on that dataset and BigQuery Job User on the dataset's project.",
      "Create a JSON key for the service account.",
      PUT(
        "npx wrangler secret put GCP_SERVICE_ACCOUNT_JSON (paste the whole JSON key), then npx wrangler secret put GCP_BILLING_TABLE (project.dataset.gcp_billing_export_v1_XXXX).",
      ),
    ],
    checkCost:
      "One small BigQuery query per refresh. BigQuery's free tier covers the first 1 TiB of queries a month, which billing-export queries stay far below for normal accounts.",
    delay: "A few hours; the export holds data only from the day it was turned on.",
  },
  azure: {
    steps: [
      "In Microsoft Entra ID, create an app registration and a client secret for it.",
      "On the subscription, open Access control (IAM) and give the app the Cost Management Reader role.",
      "Tag resources with Project to group costs by project.",
      PUT("npx wrangler secret put AZURE_TENANT_ID, AZURE_CLIENT_ID, AZURE_CLIENT_SECRET and AZURE_SUBSCRIPTION_ID."),
    ],
    checkCost:
      "No charge. Microsoft limits how often the Cost Management API can be queried, so the dashboard asks every 12 hours.",
    delay: "About 8 to 24 hours.",
  },
  cloudflare: {
    steps: [
      "In the Cloudflare dashboard, open My Profile › API Tokens and create a custom token with Account › Billing › Read for the account to watch.",
      "Copy the account ID from the account's overview page.",
      PUT("npx wrangler secret put CLOUDFLARE_BILLING_TOKEN, then npx wrangler secret put CLOUDFLARE_ACCOUNT_ID."),
    ],
    checkCost: "No charge.",
    delay: "Up to a day. Only the current billing period is available.",
  },
  digitalocean: {
    steps: [
      "In the DigitalOcean control panel, open API › Tokens and generate a token with read access to billing only (custom scopes: billing:read).",
      PUT("npx wrangler secret put DIGITALOCEAN_TOKEN."),
    ],
    checkCost: "No charge.",
    delay: "Whole months; the current month updates as the invoice preview changes.",
  },
  linode: {
    steps: [
      "In Akamai Cloud Manager, open your profile › API Tokens and create a personal access token with Account set to Read Only and everything else set to No Access.",
      PUT("npx wrangler secret put LINODE_TOKEN. Optional: LINODE_PROJECT to name the project."),
    ],
    checkCost: "No charge.",
    delay: "Whole months; the current month is the uninvoiced balance.",
  },
  anthropic: {
    steps: [
      "In the Claude Console, open Settings › Admin keys and create an Admin API key (organization admins only).",
      "Use one workspace per project: costs are grouped by workspace.",
      PUT("npx wrangler secret put ANTHROPIC_ADMIN_KEY."),
    ],
    checkCost: "No charge.",
    delay: "Usually within an hour. No data before 2026-01-01.",
  },
  openai: {
    steps: [
      "In the OpenAI platform, open Organization settings › Admin keys and create an Admin key. A normal project key cannot read costs.",
      "Use one OpenAI project per project: costs are grouped by project.",
      PUT("npx wrangler secret put OPENAI_ADMIN_KEY."),
    ],
    checkCost: "No charge.",
    delay: "Usually within a day.",
  },
  gemini: {
    steps: [
      "Gemini spend comes from the same Cloud Billing export as Google Cloud. Follow the Google Cloud steps once; both providers use the same two secrets.",
      "Optional: set GEMINI_SERVICES to a regular expression if your Gemini usage appears under other service names.",
    ],
    checkCost: "One small BigQuery query per refresh, inside the BigQuery free tier for normal accounts.",
    delay: "A few hours.",
  },
  openrouter: {
    steps: [
      "In OpenRouter, open Settings › Management keys (provisioning keys) and create one. A normal API key cannot read activity.",
      PUT("npx wrangler secret put OPENROUTER_MANAGEMENT_KEY. Optional: OPENROUTER_PROJECT to name the project."),
    ],
    checkCost: "No charge.",
    delay: "Completed days only; the API keeps the last 30 days. This browser keeps older days (see History).",
  },
  elevenlabs: {
    steps: [
      "In ElevenLabs, open Developers › API keys and create a key with read access to User and Usage.",
      "Create one key per project and name it after the project: usage is grouped by key name.",
      PUT(
        "npx wrangler secret put ELEVENLABS_API_KEY. Optional: ELEVENLABS_PLAN_PRICE_USD (your monthly plan price) if the next invoice is not shown.",
      ),
    ],
    checkCost: "No charge, and no credits are used.",
    delay: "Within a day.",
  },
  deepgram: {
    steps: [
      "In the Deepgram console, create an API key with the Owner or Admin role, which can read billing.",
      PUT("npx wrangler secret put DEEPGRAM_API_KEY."),
    ],
    checkCost: "No charge.",
    delay: "Within a day.",
  },
  together: {
    steps: [
      "In Together AI, open Settings › API keys and create an organization-scoped key. A project key gets 403.",
      PUT("npx wrangler secret put TOGETHER_ORG_API_KEY."),
      "Optional: name Together project IDs with PROJECT_ALIASES.",
    ],
    checkCost: "No charge.",
    delay: "Up to an hour this month, up to a day for earlier months.",
  },
  vercel: {
    steps: [
      "In Vercel, open Account settings › Tokens and create a token scoped to the team. The account needs the Billing or Viewer role on the team.",
      "Copy the team ID from Team settings › General.",
      PUT("npx wrangler secret put VERCEL_TOKEN, then npx wrangler secret put VERCEL_TEAM_ID."),
    ],
    checkCost: "No charge.",
    delay: "Within a day.",
  },
  github: {
    steps: [
      "Create a fine-grained personal access token. For a personal account: Plan, read-only. For an organization: Administration, read-only (the organization must use the enhanced billing platform).",
      PUT(
        "npx wrangler secret put GITHUB_BILLING_TOKEN, then GITHUB_BILLING_USER (your username) or GITHUB_BILLING_ORG (the organization).",
      ),
    ],
    checkCost: "No charge.",
    delay: "Within a day.",
  },
  mongodb: {
    steps: [
      "In Atlas, open Organization › Access Manager › Service Accounts and create one with the Organization Billing Viewer role.",
      "Copy the client ID and secret, and the organization ID from Organization settings.",
      "If the organization enforces an API access list, add Cloudflare's addresses or turn the list off for this account.",
      PUT("npx wrangler secret put ATLAS_CLIENT_ID, ATLAS_CLIENT_SECRET and ATLAS_ORG_ID."),
    ],
    checkCost: "No charge.",
    delay: "Charges usually post the next day.",
  },
  twilio: {
    steps: [
      "In the Twilio Console, open Account › API keys and create a Standard key.",
      PUT(
        "npx wrangler secret put TWILIO_ACCOUNT_SID, TWILIO_API_KEY_SID and TWILIO_API_KEY_SECRET. Optional: TWILIO_PROJECT to name the project.",
      ),
    ],
    checkCost: "No charge.",
    delay: "Within a day.",
  },
};

/** Steps to register an OAuth app once, so "Sign in with <provider>" works instead of a key. */
export const SIGNIN_STEPS: Record<OAuthGroup, string[]> = {
  github: [
    "Create the app where the bills are paid. For an organization, open the organization's Settings › Developer settings › GitHub Apps › New GitHub App; for a personal account, your own Settings › Developer settings › GitHub Apps.",
    "Name it, set the Homepage URL to this site, and add the callback URL shown below. Keep Expire user authorization tokens ticked. Untick Webhook › Active.",
    "Permissions: for an organization, Organization permissions › Administration: Read-only (you must be an organization owner); for a personal account, Account permissions › Plan: Read-only. Nothing else.",
    "Where can this app be installed: Only on this account. Create it, then on its page click Install App and install it on that account.",
    "Note the Client ID (it starts with Iv; not the App ID) and generate a client secret.",
    "Run npx wrangler secret put GITHUB_OAUTH_CLIENT_ID, then npx wrangler secret put GITHUB_OAUTH_CLIENT_SECRET. For an organization, also npx wrangler secret put GITHUB_BILLING_ORG (the organization's login name).",
    "Press Sign in with GitHub in Settings. The sign-in renews itself at each refresh and lasts 6 months without use.",
  ],
  azure: [
    "In the Microsoft Entra admin center, open App registrations › New registration. Supported account types: this directory only.",
    "Redirect URI: platform Web, with the callback URL shown below.",
    "Under API permissions, add Azure Service Management › user_impersonation (delegated).",
    "Under Certificates & secrets, add a client secret (it lasts at most 24 months; set a reminder).",
    "Run npx wrangler secret put AZURE_OAUTH_CLIENT_ID (Application ID), AZURE_OAUTH_CLIENT_SECRET (the secret's value) and AZURE_TENANT_ID (Directory ID; the directory that holds the subscription).",
    "Your own account needs Cost Management Reader (or Reader) on the subscription. Press Sign in with Microsoft in Settings; it uses the first enabled subscription unless AZURE_SUBSCRIPTION_ID is set.",
    "The sign-in renews itself at each refresh and ends after 90 days without one, or if you revoke sessions in your Microsoft account.",
  ],
  google: [
    "Turn on Cloud Billing export to BigQuery first (standard usage cost), as in the steps above.",
    "In Google Cloud console, open Google Auth Platform and choose the Personal user type: only your own account can sign in, and the sign-in does not expire after 7 days.",
    "Under Clients, create an OAuth client of type Web application, with the callback URL shown below as an authorized redirect URI.",
    "Run npx wrangler secret put GOOGLE_OAUTH_CLIENT_ID, then npx wrangler secret put GOOGLE_OAUTH_CLIENT_SECRET.",
    "Your account needs BigQuery Job User on the export's project and BigQuery Data Viewer on its dataset (owners have both).",
    "Press Sign in with Google in Settings. It finds the billing export table itself, or uses GCP_BILLING_TABLE if set. One sign-in serves both Google Cloud and Gemini API.",
  ],
  digitalocean: [
    "In the DigitalOcean control panel, open API › OAuth Applications › Register OAuth Application.",
    "Use the callback URL shown below.",
    "Run npx wrangler secret put DIGITALOCEAN_OAUTH_CLIENT_ID, then npx wrangler secret put DIGITALOCEAN_OAUTH_CLIENT_SECRET.",
    "Press Sign in with DigitalOcean in Settings. It asks only for billing:read (balance, billing history and invoices).",
  ],
  linode: [
    "In Cloud Manager, open your profile › OAuth Apps › Add an OAuth App. Leave Public unticked (public apps get no lasting sign-in).",
    "Callback URL: the one shown below.",
    "Run npx wrangler secret put LINODE_OAUTH_CLIENT_ID, then npx wrangler secret put LINODE_OAUTH_CLIENT_SECRET.",
    "Press Sign in with Linode in Settings. It asks only for account:read_only; your user needs permission to list invoices.",
    "To revoke it later, remove the app under Profile › Authorized Apps as well as pressing Sign out.",
  ],
};
