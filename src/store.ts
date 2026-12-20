import { PROVIDERS } from "./providers";
import type { Provider, ProviderSnapshot } from "./types";
import { makeProjectMapper } from "./util";

const KEY = (id: string) => `snapshot:${id}`;

function baseSnapshot(p: Provider): Omit<ProviderSnapshot, "status" | "fetchedAt"> {
  return { id: p.id, name: p.name, currency: "USD", daily: [], notes: [...p.notes], setup: p.setup };
}

export async function readSnapshot(env: Env, p: Provider): Promise<ProviderSnapshot | null> {
  return env.CACHE.get<ProviderSnapshot>(KEY(p.id), "json");
}

/** Fetches one provider and stores the result. A failed fetch keeps the last good data. */
export async function refreshProvider(env: Env, p: Provider, now = new Date()): Promise<ProviderSnapshot> {
  const fetchedAt = now.toISOString();
  if (!p.isConfigured(env)) {
    // Nothing to fetch. Write only when the state changes, to stay within KV write limits.
    const previous = await readSnapshot(env, p);
    if (previous?.status === "not_connected") return previous;
    const snap: ProviderSnapshot = { ...baseSnapshot(p), status: "not_connected", fetchedAt };
    await env.CACHE.put(KEY(p.id), JSON.stringify(snap));
    return snap;
  }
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
    const snap: ProviderSnapshot = {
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

export async function refreshWhere(env: Env, filter: (p: Provider) => boolean): Promise<ProviderSnapshot[]> {
  return Promise.all(PROVIDERS.filter(filter).map((p) => refreshProvider(env, p)));
}

/** All snapshots for the dashboard. Providers never fetched show as not connected or pending. */
export async function readAll(env: Env): Promise<ProviderSnapshot[]> {
  return Promise.all(
    PROVIDERS.map(async (p) => {
      const snap = await readSnapshot(env, p);
      if (snap) {
        // Status can change when a secret is added or removed between refreshes.
        if (!p.isConfigured(env)) return { ...baseSnapshot(p), status: "not_connected" as const, fetchedAt: snap.fetchedAt };
        if (snap.status === "not_connected") {
          return { ...baseSnapshot(p), status: "pending" as const, message: "Connected. Waiting for the first refresh.", fetchedAt: snap.fetchedAt };
        }
        return { ...snap, setup: p.setup };
      }
      return {
        ...baseSnapshot(p),
        status: p.isConfigured(env) ? ("pending" as const) : ("not_connected" as const),
        message: p.isConfigured(env) ? "Connected. Waiting for the first refresh." : undefined,
        fetchedAt: new Date(0).toISOString(),
      };
    }),
  );
}
