import { PROVIDERS } from "./providers";
import { isConfigured, isEnabled, readSettings, type Settings } from "./settings";
import type { Provider, ProviderSnapshot } from "./types";
import { makeProjectMapper } from "./util";

const KEY = (id: string) => `snapshot:${id}`;

function baseSnapshot(p: Provider): Omit<ProviderSnapshot, "status" | "fetchedAt"> {
  return {
    id: p.id,
    name: p.name,
    category: p.category,
    currency: "USD",
    daily: [],
    notes: [...p.notes],
    setup: p.setup,
  };
}

export async function readSnapshot(env: Env, p: Provider): Promise<ProviderSnapshot | null> {
  return env.CACHE.get<ProviderSnapshot>(KEY(p.id), "json");
}

/** Fetches one configured provider and stores the result. A failed fetch keeps the last good data. */
export async function refreshProvider(env: Env, p: Provider, now = new Date()): Promise<ProviderSnapshot> {
  const fetchedAt = now.toISOString();
  const started = Date.now();
  try {
    const result = await p.fetchCosts(env, { now, project: makeProjectMapper(env.PROJECT_ALIASES) });
    const snap: ProviderSnapshot = {
      ...baseSnapshot(p),
      status: "ok",
      fetchedAt,
      attemptedAt: fetchedAt,
      daily: result.daily,
      dailyFrom: result.dailyFrom,
      monthly: result.monthly,
      monthlyOnly: result.monthlyOnly,
      notes: [...p.notes, ...(result.notes ?? [])],
      extra: result.extra,
    };
    await env.CACHE.put(KEY(p.id), JSON.stringify(snap));
    console.log(
      JSON.stringify({ msg: "provider refreshed", provider: p.id, rows: snap.daily.length, ms: Date.now() - started }),
    );
    return snap;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(JSON.stringify({ msg: "provider refresh failed", provider: p.id, error: message }));
    const previous = await readSnapshot(env, p);
    const snap = {
      ...(previous && previous.status !== "not_connected" ? previous : baseSnapshot(p)),
      status: "error",
      message,
      fetchedAt: previous?.fetchedAt ?? fetchedAt,
      attemptedAt: fetchedAt,
      notes: [...p.notes],
      setup: p.setup,
    } as ProviderSnapshot;
    await env.CACHE.put(KEY(p.id), JSON.stringify(snap));
    return snap;
  }
}

const HOUR = 3600_000;
/** How often the cron refreshes a provider. A little under the nominal interval absorbs cron jitter. */
const CRON_INTERVAL_MS = { frequent: 3 * HOUR - 10 * 60_000, twice_daily: 12 * HOUR - 15 * 60_000 } as const;
/** How soon a manual refresh may fetch a provider again. AWS Cost Explorer charges per request. */
const MANUAL_INTERVAL_MS = { frequent: 5 * 60_000, twice_daily: 11 * HOUR } as const;

function lastAttempt(snap: ProviderSnapshot | null): number {
  if (!snap || snap.status === "not_connected") return 0;
  return new Date(snap.attemptedAt ?? snap.fetchedAt).getTime();
}

/**
 * Switched-on, connected providers whose last attempt is older than their interval, the
 * longest-waiting first. The caller refreshes them one per Worker invocation: on the Free
 * plan an invocation may make only 50 outgoing requests, and some providers need 15.
 */
export async function dueProviders(
  env: Env,
  mode: "cron" | "manual",
  now = Date.now(),
  settings?: Settings,
): Promise<Provider[]> {
  const s = settings ?? (await readSettings(env));
  const intervals = mode === "cron" ? CRON_INTERVAL_MS : MANUAL_INTERVAL_MS;
  const candidates = PROVIDERS.filter((p) => isEnabled(s, p) && isConfigured(env, p));
  const withAge = await Promise.all(
    candidates.map(async (p) => ({ p, last: lastAttempt(await readSnapshot(env, p)) })),
  );
  return withAge
    .filter(({ p, last }) => now - last >= intervals[p.schedule])
    .sort((a, b) => a.last - b.last)
    .map(({ p }) => p);
}

/** Snapshots of every switched-on provider, for the dashboard. */
export async function readAll(env: Env, settings?: Settings): Promise<ProviderSnapshot[]> {
  const s = settings ?? (await readSettings(env));
  return Promise.all(
    PROVIDERS.filter((p) => isEnabled(s, p)).map(async (p): Promise<ProviderSnapshot> => {
      if (!isConfigured(env, p)) {
        return { ...baseSnapshot(p), status: "not_connected", fetchedAt: new Date(0).toISOString() };
      }
      const snap = await readSnapshot(env, p);
      if (!snap || snap.status === "not_connected") {
        return {
          ...baseSnapshot(p),
          status: "pending",
          message: "Connected. Waiting for the first refresh.",
          fetchedAt: new Date(0).toISOString(),
        };
      }
      return { ...snap, name: p.name, category: p.category, setup: p.setup };
    }),
  );
}
