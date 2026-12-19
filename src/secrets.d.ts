// Secrets are set with `wrangler secret put` and are not in wrangler.jsonc, so `wrangler types`
// cannot see them. They are optional: a provider without its secrets shows a "connect" state.
interface Env {
  // Sign-in (one of the two modes)
  DASHBOARD_PASSWORD?: string;
  SESSION_SECRET?: string;
  ACCESS_TEAM_DOMAIN?: string;
  ACCESS_AUD?: string;
  // Project names
  PROJECT_ALIASES?: string;
  // AWS
  AWS_ACCESS_KEY_ID?: string;
  AWS_SECRET_ACCESS_KEY?: string;
  // Claude API
  ANTHROPIC_ADMIN_KEY?: string;
  // Gemini API (Cloud Billing export in BigQuery)
  GCP_SERVICE_ACCOUNT_JSON?: string;
  GCP_BILLING_TABLE?: string;
  GEMINI_SERVICES?: string;
  // ElevenLabs
  ELEVENLABS_API_KEY?: string;
  ELEVENLABS_PLAN_PRICE_USD?: string;
}
