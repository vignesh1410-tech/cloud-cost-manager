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
      daily: result.daily,
      dailyFrom: result.dailyFrom,
      monthly: result.monthly,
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
      notes: [...p.notes],
      setup: p.setup,
    } as ProviderSnapshot;
    await env.CACHE.put(KEY(p.id), JSON.stringify(snap));
    return snap;
  }
}

/**
 * Refreshes providers that pass the filter, are switched on and have their secrets.
 * Providers run in parallel; each one handles its own errors.
 */
export async function refreshWhere(
  env: Env,
  filter: (p: Provider) => boolean,
  settings?: Settings,
): Promise<ProviderSnapshot[]> {
  const s = settings ?? (await readSettings(env));
  const due = PROVIDERS.filter((p) => filter(p) && isEnabled(s, p) && isConfigured(env, p));
  return Promise.all(due.map((p) => refreshProvider(env, p)));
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
