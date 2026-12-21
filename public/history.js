// History kept in this browser (localStorage). Some providers return only recent data
// (OpenRouter: 30 days, Cloudflare: the current billing period, AWS daily: 92 days), so each
// page load stores what it receives and fills in older days on later visits.
// Nothing here is sent anywhere: it is read and written in this browser only.
"use strict";

window.ccmHistory = (function () {
  const KEY = "ccm-history-v1";
  const OFF_KEY = "ccm-history-off";
  const KEEP_DAYS = 760;
  const KEEP_MONTHS = 36;

  const enabled = () => localStorage.getItem(OFF_KEY) !== "1";

  function read() {
    try {
      const v = JSON.parse(localStorage.getItem(KEY) || "null");
      return v && v.v === 1 && v.p ? v : { v: 1, p: {} };
    } catch {
      return { v: 1, p: {} };
    }
  }

  function write(store) {
    let text = JSON.stringify(store);
    for (let i = 0; i < 8; i++) {
      try {
        localStorage.setItem(KEY, text);
        return true;
      } catch {
        // Over the browser's storage quota: drop the oldest 90 days everywhere and try again.
        for (const h of Object.values(store.p)) {
          const days = Object.keys(h.d).sort();
          for (const d of days.slice(0, 90)) delete h.d[d];
        }
        text = JSON.stringify(store);
      }
    }
    console.warn("Cost history could not be saved in this browser (storage full).");
    return false;
  }

  const pack = (r) => [r.project, r.service, r.gross, r.net];
  const unpack = (date, a) => ({ date, project: a[0], service: a[1], gross: a[2], net: a[3] });

  function byDate(rows) {
    const m = {};
    for (const r of rows) (m[r.date] = m[r.date] || []).push(pack(r));
    return m;
  }

  /**
   * Fresh data is the truth for every date it covers. Stored dates older than the fresh data
   * are added back. Returns the providers with history filled in and saves the merged store.
   */
  function merge(providers) {
    if (!enabled()) return providers;
    const store = read();
    const today = new Date().toISOString().slice(0, 10);
    const cutDay = new Date(Date.now() - KEEP_DAYS * 86400000).toISOString().slice(0, 10);
    const cutMonth = (() => {
      const d = new Date();
      d.setUTCMonth(d.getUTCMonth() - KEEP_MONTHS);
      return d.toISOString().slice(0, 7);
    })();
    const out = providers.map((p) => {
      const live = (p.status === "ok" || p.status === "error") && (p.daily.length || (p.monthly || []).length);
      // Subscriptions are rebuilt from the list in Settings every time, so they need no history.
      if (!live || p.id === "subscriptions") return p;
      const h = store.p[p.id] || { n: p.name, d: {}, m: {} };
      h.n = p.name;

      const freshDays = p.daily.map((r) => r.date).sort();
      const dayStart = p.dailyFrom || freshDays[0] || null;
      if (dayStart) {
        for (const d of Object.keys(h.d)) if (d >= dayStart || d < cutDay) delete h.d[d];
        Object.assign(h.d, byDate(p.daily));
      }
      const freshMonths = (p.monthly || []).map((r) => r.date).sort();
      if (freshMonths.length) {
        for (const m of Object.keys(h.m)) if (m >= freshMonths[0] || m < cutMonth) delete h.m[m];
        Object.assign(h.m, byDate(p.monthly));
      }
      h.t = today;
      store.p[p.id] = h;

      const olderDays = Object.keys(h.d)
        .filter((d) => !dayStart || d < dayStart)
        .sort();
      const olderMonths = Object.keys(h.m)
        .filter((m) => !freshMonths.length || m < freshMonths[0])
        .sort();
      if (!olderDays.length && !olderMonths.length) return p;
      return {
        ...p,
        daily: olderDays.flatMap((d) => h.d[d].map((a) => unpack(d, a))).concat(p.daily),
        dailyFrom: olderDays.length ? olderDays[0] : p.dailyFrom,
        monthly: (p.monthly || []).length
          ? olderMonths.flatMap((m) => h.m[m].map((a) => unpack(m, a))).concat(p.monthly)
          : p.monthly,
        fromHistory: olderDays.length && dayStart ? { since: olderDays[0], until: dayStart } : undefined,
      };
    });
    write(store);
    return out;
  }

  function info() {
    const text = localStorage.getItem(KEY) || "";
    const store = read();
    const firsts = Object.values(store.p)
      .flatMap((h) => Object.keys(h.d).sort().slice(0, 1).concat(Object.keys(h.m).sort().slice(0, 1)))
      .sort();
    return {
      enabled: enabled(),
      bytes: new Blob([text]).size,
      providers: Object.values(store.p).map((h) => h.n),
      since: firsts[0] || null,
    };
  }

  function clear() {
    localStorage.removeItem(KEY);
  }

  function setEnabled(on) {
    if (on) localStorage.removeItem(OFF_KEY);
    else {
      localStorage.setItem(OFF_KEY, "1");
      clear();
    }
  }

  /** The stored history as a JSON file, made in the browser. No request is made. */
  function download() {
    const store = read();
    const rows = [];
    for (const [id, h] of Object.entries(store.p)) {
      for (const [d, list] of Object.entries(h.d)) for (const a of list) rows.push({ provider: id, ...unpack(d, a) });
      for (const [m, list] of Object.entries(h.m))
        for (const a of list) rows.push({ provider: id, ...unpack(m, a), month: true });
    }
    const blob = new Blob([JSON.stringify({ exportedAt: new Date().toISOString(), rows }, null, 1)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `cost-history-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  return { merge, info, clear, setEnabled, download, enabled };
})();
