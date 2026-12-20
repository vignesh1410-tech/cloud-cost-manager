import type { OAuthGroup } from "./oauth";

/** One cost line: a day (YYYY-MM-DD) or a month (YYYY-MM), for one project and one service. */
export interface CostRow {
  date: string;
  project: string;
  service: string;
  /** Cost before credits and refunds, in USD. */
  gross: number;
  /** Cost after credits and refunds, in USD (what is actually paid). */
  net: number;
}

export type ProviderStatus = "ok" | "not_connected" | "pending" | "error";

export interface SetupInfo {
  /** Secrets to set with `wrangler secret put`. */
  secrets: string[];
  /** Optional secrets or vars. */
  optional?: string[];
  /** One-line instruction for the connect state. */
  hint: string;
  /** Link to the provider docs. */
  docs: string;
}

export interface ProviderSnapshot {
  id: string;
  name: string;
  category?: ProviderCategory;
  status: ProviderStatus;
  message?: string;
  /** Time of the last successful fetch (or of the first failed one, when none succeeded). */
  fetchedAt: string;
  /** Time of the last fetch attempt, successful or not. Drives the refresh schedule. */
  attemptedAt?: string;
  currency: "USD";
  /** Daily rows; the first day they cover is `dailyFrom`. */
  daily: CostRow[];
  dailyFrom?: string;
  /** Optional monthly rows, for history older than the daily rows. */
  monthly?: CostRow[];
  /** True when the provider reports only whole months (no daily rows). */
  monthlyOnly?: boolean;
  /** Plain statements about what the numbers include and leave out. */
  notes: string[];
  setup: SetupInfo;
  /** Provider-specific extras the UI may show (for example a subscription plan). */
  extra?: Record<string, unknown>;
}

/** The data a provider returns; the store adds id, name, status and time. */
export interface ProviderResult {
  daily: CostRow[];
  dailyFrom?: string;
  monthly?: CostRow[];
  monthlyOnly?: boolean;
  notes?: string[];
  extra?: Record<string, unknown>;
}

export type ProviderCategory = "cloud" | "ai" | "platform" | "communications";

export interface Provider {
  id: string;
  name: string;
  category: ProviderCategory;
  /**
   * "twice_daily": refreshed every 12 hours (paid or tightly rate-limited APIs such as AWS Cost
   * Explorer and Azure Cost Management). "frequent": refreshed every 3 hours.
   */
  schedule: "twice_daily" | "frequent";
  setup: SetupInfo;
  /** Static notes, shown even before the provider is connected. */
  notes: string[];
  /** Defaults to: every secret in setup.secrets is set. */
  isConfigured?(env: Env): boolean;
  /**
   * Sign-in group for "Sign in with <provider>" (see ../oauth.ts). The provider uses the
   * signed-in account when its API key secrets are not set.
   */
  oauth?: OAuthGroup;
  fetchCosts(env: Env, ctx: FetchContext): Promise<ProviderResult>;
}

export interface FetchContext {
  /** Current time. */
  now: Date;
  /** Maps a raw project key (tag value, workspace name, API key name) to a display name. */
  project(raw: string | null | undefined): string;
}
