// Cloud Cost Manager dashboard and projects pages. No framework, no build step.
// Reads /api/data (cached snapshots) and renders the summary, cards, chart and tables.
// <body data-page="projects"> switches the cards and chart from providers to projects.
"use strict";

(function () {
  const $ = (sel) => document.querySelector(sel);
  const PAGE = document.body.dataset.page || "dashboard";
  const SPLIT_KEY = "ccm-split";
  const state = {
    data: null,
    /** Providers exactly as stored; state.data.providers may have shared costs split. */
    raw: null,
    split: localStorage.getItem(SPLIT_KEY) !== "off",
    basis: "gross",
    range: "30d",
    customFrom: null,
    customTo: null,
    activeIndex: -1,
    chart: null,
  };

  // ---------- formatting ----------

  const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
  const usdCompact = new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    notation: "compact",
    maximumFractionDigits: 1,
  });
  const intFmt = new Intl.NumberFormat("en-US");
  const rel = new Intl.RelativeTimeFormat("en", { numeric: "auto" });

  function money(n) {
    if (n > 0 && n < 0.005) return "<$0.01";
    if (Math.abs(n) < 0.005) return "$0.00";
    return usd.format(n);
  }
  function axisMoney(n) {
    if (n === 0) return "$0";
    if (n < 1) return "$" + n.toFixed(2);
    if (n < 10) return "$" + (Number.isInteger(n) ? n : n.toFixed(1));
    return n >= 10000 ? usdCompact.format(n) : "$" + intFmt.format(Math.round(n));
  }
  function esc(s) {
    return String(s).replace(
      /[&<>"']/g,
      (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c],
    );
  }
  function ago(iso) {
    const t = new Date(iso).getTime();
    if (!t) return "never";
    const s = Math.round((t - Date.now()) / 1000);
    const abs = Math.abs(s);
    if (abs < 60) return rel.format(s, "second");
    if (abs < 3600) return rel.format(Math.round(s / 60), "minute");
    if (abs < 86400) return rel.format(Math.round(s / 3600), "hour");
    return rel.format(Math.round(s / 86400), "day");
  }

  // ---------- dates (UTC, YYYY-MM-DD strings) ----------

  const todayStr = () => new Date().toISOString().slice(0, 10);
  function addDays(s, n) {
    const d = new Date(s + "T00:00:00Z");
    d.setUTCDate(d.getUTCDate() + n);
    return d.toISOString().slice(0, 10);
  }
  function addMonths(s, n) {
    const d = new Date(s.slice(0, 7) + "-01T00:00:00Z");
    d.setUTCMonth(d.getUTCMonth() + n);
    return d.toISOString().slice(0, 10);
  }
  const monthStart = (s) => s.slice(0, 7) + "-01";
  function monthEnd(s) {
    return addDays(addMonths(s, 1), -1);
  }
  function daysBetween(a, b) {
    return Math.round((new Date(b + "T00:00:00Z") - new Date(a + "T00:00:00Z")) / 86400000);
  }
  const dayLabel = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
  const monthLabel = new Intl.DateTimeFormat("en-US", { month: "short", year: "numeric", timeZone: "UTC" });
  const monthLong = new Intl.DateTimeFormat("en-US", { month: "long", timeZone: "UTC" });
  const fmtDay = (s) => dayLabel.format(new Date(s + "T00:00:00Z"));
  const fmtMonth = (s) => monthLabel.format(new Date(s.slice(0, 7) + "-01T00:00:00Z"));
  const fmtMonthLong = (s) => monthLong.format(new Date(s.slice(0, 7) + "-01T00:00:00Z"));

  // ---------- data helpers ----------

  // Colour follows the provider: slots 1-6 go to connected providers in registry order and do not
  // change with the date range or the amounts. Providers past the sixth share the gray "Other".
  const MAX_SLOTS = 6;
  let slotOf = new Map();
  function assignSlots() {
    slotOf = new Map();
    state.data.providers
      .filter((p) => p.status !== "not_connected")
      .forEach((p, i) => slotOf.set(p.id, i < MAX_SLOTS ? i + 1 : 0));
  }
  const seriesVar = (id) => {
    const slot = slotOf.get(id);
    return slot ? `var(--s${slot})` : "var(--s-other)";
  };

  // Projects get their own slots, by total spend over all stored history (before credits). That order
  // does not change with the date range, the basis or the split, so a project keeps its colour.
  // Unassigned is always gray: it is the absence of a project, not a project.
  let projectSlotOf = new Map();
  function assignProjectSlots() {
    const totals = new Map();
    for (const p of applyAllocation(state.raw)) {
      if (!hasData(p)) continue;
      const rows = p.monthly && p.monthly.length ? p.monthly : p.daily;
      for (const r of rows) totals.set(r.project, (totals.get(r.project) || 0) + Math.max(0, r.gross));
    }
    projectSlotOf = new Map();
    let n = 0;
    [...totals]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .forEach(([name]) => {
        // Unassigned (no project) and Shared (AWS cost category default) are not projects: gray.
        if (name === "Unassigned" || name === "Shared") projectSlotOf.set(name, 0);
        else projectSlotOf.set(name, n < MAX_SLOTS ? ++n : 0);
      });
  }
  const projectVar = (name) => {
    const slot = projectSlotOf.get(name);
    return slot ? `var(--s${slot})` : "var(--s-other)";
  };
  const val = (r) => (state.basis === "net" ? r.net : r.gross);
  const hasData = (p) =>
    (p.status === "ok" || p.status === "error") && (p.daily.length > 0 || (p.monthly || []).length > 0);
  const withData = () => state.data.providers.filter(hasData);

  function dailyIn(p, from, to) {
    return p.daily.filter((r) => r.date >= from && r.date <= to);
  }
  function sum(rows, fn = val) {
    let t = 0;
    for (const r of rows) t += fn(r);
    return t;
  }
  function groupBy(rows, key) {
    const m = new Map();
    for (const r of rows) {
      const k = r[key];
      if (!m.has(k)) m.set(k, []);
      m.get(k).push(r);
    }
    return m;
  }
  /** Rows for one calendar month: monthly rows when the provider has them, else daily rows. */
  function monthRows(p, monthKey) {
    if (p.monthly && p.monthly.length) return p.monthly.filter((r) => r.date === monthKey);
    const from = monthKey + "-01";
    return dailyIn(p, from, monthEnd(from));
  }

  /**
   * This month's rows. Monthly-only providers (DigitalOcean, Linode) have one row per project
   * and service for the month, dated YYYY-MM, instead of daily rows.
   */
  function currentRows(p, mStart, today) {
    if (p.monthlyOnly) return (p.monthly || []).filter((r) => r.date === mStart.slice(0, 7));
    return dailyIn(p, mStart, today);
  }
  /**
   * Run-rate forecast for the month. Daily rows use completed days only (today is partial);
   * a monthly-only total covers the month so far, today included.
   */
  function forecastOf(rows, today) {
    const day = Number(today.slice(8, 10));
    const days = Number(monthEnd(today).slice(8, 10));
    const daily = rows.filter((r) => r.date.length === 10);
    const monthly = sum(rows.filter((r) => r.date.length === 7));
    if (day <= 1 && daily.length) return null;
    const fromDaily = day > 1 ? (sum(daily.filter((r) => r.date < today)) / (day - 1)) * days : 0;
    return fromDaily + (monthly / day) * days;
  }

  // ---------- shared-cost split ----------

  const rules = () => (state.data && state.data.allocation && state.data.allocation.rules) || [];

  /** The rule for one provider and project: a provider's own rule wins over an all-providers rule. */
  function ruleFor(providerId, project) {
    const key = project.toLowerCase();
    let any = null;
    for (const r of rules()) {
      if (r.source.toLowerCase() !== key) continue;
      if (r.provider === providerId) return r;
      if (r.provider === "*") any = r;
    }
    return any;
  }

  /** Spend per month and project, leaving out projects that are themselves split. */
  function weightsOf(rows, sources) {
    const w = new Map();
    for (const r of rows) {
      if (sources.has(r.project.toLowerCase())) continue;
      const m = r.date.slice(0, 7);
      if (!w.has(m)) w.set(m, new Map());
      const pm = w.get(m);
      pm.set(r.project, (pm.get(r.project) || 0) + Math.max(0, r.gross));
    }
    return w;
  }
  function fractions(map) {
    if (!map) return null;
    const total = [...map.values()].reduce((a, b) => a + b, 0);
    if (total <= 0) return null;
    return [...map].filter(([, v]) => v > 0).map(([k, v]) => [k, v / total]);
  }

  /**
   * Applies the shared-cost rules. "fixed" splits by the stored percents. "proportional" splits each
   * month in proportion to that month's own spend per project at the same provider, or across all
   * providers when that provider has no project spend that month. A row no rule can split stays as is.
   * Split rows keep their service, labelled with the project they came from.
   */
  function applyAllocation(providers) {
    if (!rules().length) return providers;
    const sources = new Set(rules().map((r) => r.source.toLowerCase()));
    const global = weightsOf(
      providers.filter(hasData).flatMap((p) => (p.monthly && p.monthly.length ? p.monthly : p.daily)),
      sources,
    );
    return providers.map((p) => {
      if (!hasData(p)) return p;
      const split = (rows) => {
        if (!rows || !rows.length) return rows;
        const local = weightsOf(rows, sources);
        const out = [];
        for (const r of rows) {
          const rule = ruleFor(p.id, r.project);
          let parts = null;
          if (rule && rule.method === "fixed") parts = Object.entries(rule.shares).map(([k, v]) => [k, v / 100]);
          else if (rule) {
            const m = r.date.slice(0, 7);
            parts = fractions(local.get(m)) || fractions(global.get(m));
          }
          if (!parts) {
            out.push(r);
            continue;
          }
          for (const [project, f] of parts) {
            out.push({
              ...r,
              project,
              service: `${r.service} (from ${r.project})`,
              gross: r.gross * f,
              net: r.net * f,
            });
          }
        }
        return out;
      };
      return { ...p, daily: split(p.daily), monthly: split(p.monthly) };
    });
  }

  function derive() {
    const providers = state.split ? applyAllocation(state.raw) : state.raw;
    state.data = { ...state.data, providers };
  }

  function renderSplitLine() {
    const el = $("#split-line");
    if (!el) return;
    const n = rules().length;
    el.hidden = n === 0;
    if (!n) return;
    const what = rules()
      .map((r) => r.source)
      .filter((v, i, a) => a.indexOf(v) === i)
      .join(", ");
    el.innerHTML = state.split
      ? `<span>Shared costs are split across projects (${esc(what)}).</span> <button type="button" class="link-btn" data-split="off">Show them unsplit</button> <a href="/settings#shared">Edit rules</a>`
      : `<span>Shared costs are shown as their own projects (${esc(what)}).</span> <button type="button" class="link-btn" data-split="on">Split them</button>`;
  }

  // ---------- summary ----------

  function renderSummary() {
    const today = todayStr();
    const mStart = monthStart(today);
    const providers = withData();
    const mtdRows = providers.flatMap((p) => currentRows(p, mStart, today));
    const mtd = sum(mtdRows);
    const other = sum(mtdRows, (r) => (state.basis === "net" ? r.gross : r.net));
    const monthName = fmtMonthLong(today);

    $("#mtd-label").textContent = `${monthName} spend to date`;
    $("#mtd-value").textContent = providers.length ? money(mtd) : "–";
    $("#mtd-sub").textContent = providers.length
      ? `${state.basis === "net" ? "Before credits" : "After credits"} ${money(other)} · ${fmtDay(mStart)} to ${fmtDay(today)}`
      : "No provider connected yet.";

    // Run-rate forecast on completed days only: today's data is always partial.
    const dayOfMonth = Number(today.slice(8, 10));
    const daysInMonth = Number(monthEnd(today).slice(8, 10));
    $("#forecast-label").textContent = `Forecast for ${monthName}`;
    const forecast = providers.length ? forecastOf(mtdRows, today) : null;
    if (forecast != null) {
      $("#forecast-value").textContent = money(forecast);
      $("#forecast-note").textContent =
        dayOfMonth > 1
          ? `Daily average of the first ${dayOfMonth - 1} days × ${daysInMonth}`
          : "Run rate of the month so far";
    } else {
      $("#forecast-value").textContent = "–";
      $("#forecast-note").textContent = "Available from the 2nd of the month";
    }

    const lastKey = addMonths(today, -1).slice(0, 7);
    const lastTotal = sum(providers.flatMap((p) => monthRows(p, lastKey)));
    $("#lastmonth-label").textContent = fmtMonthLong(lastKey);
    $("#lastmonth-value").textContent = providers.length ? money(lastTotal) : "–";
    $("#lastmonth-note").textContent = providers.length ? "Full month" : "";

    const byProject = [...groupBy(mtdRows, "project")]
      .map(([name, rows]) => [name, sum(rows)])
      .sort((a, b) => b[1] - a[1]);
    if (byProject.length && byProject[0][1] > 0) {
      $("#topproject-value").textContent = byProject[0][0];
      const share = mtd > 0 ? Math.round((byProject[0][1] / mtd) * 100) : 0;
      $("#topproject-note").textContent = `${money(byProject[0][1])}, ${share}% of this month`;
    } else {
      $("#topproject-value").textContent = "–";
      $("#topproject-note").textContent = "";
    }
  }

  // ---------- provider cards ----------

  const CHEVRON =
    '<svg class="chev" viewBox="0 0 16 16" aria-hidden="true"><path d="M6 4l4 4-4 4" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';

  function badge(p) {
    if (p.extra && p.extra.manual) return '<span class="badge">Typed in</span>';
    if (p.status === "ok") return '<span class="badge badge-ok">Live</span>';
    if (p.status === "error") return '<span class="badge badge-error">Refresh failed</span>';
    if (p.status === "pending") return '<span class="badge badge-pending">Waiting for data</span>';
    return '<span class="badge">Not connected</span>';
  }

  function planBlock(p) {
    const plan = p.extra && p.extra.plan;
    if (!plan) return "";
    const used = plan.creditsUsed;
    const limit = plan.creditLimit;
    const pct = used != null && limit ? Math.min(100, Math.round((used / limit) * 100)) : null;
    const parts = [];
    if (plan.tier) parts.push(esc(plan.tier.charAt(0).toUpperCase() + plan.tier.slice(1)) + " plan");
    if (plan.priceUsd != null) parts.push(`${money(plan.priceUsd)} a month`);
    if (used != null && limit) parts.push(`${intFmt.format(used)} of ${intFmt.format(limit)} credits used`);
    if (plan.resetsAt) parts.push(`resets ${fmtDay(plan.resetsAt.slice(0, 10))}`);
    return `<div class="plan"><p>${parts.join(" · ")}</p>${
      pct != null
        ? `<div class="meter" role="img" aria-label="${pct}% of credits used"><span style="width:${pct}%"></span></div>`
        : ""
    }</div>`;
  }

  function projectsBlock(p, mStart, today) {
    const rows = currentRows(p, mStart, today);
    const total = sum(rows);
    const projects = [...groupBy(rows, "project")]
      .map(([name, prow]) => ({ name, total: sum(prow), rows: prow }))
      .filter((x) => Math.abs(x.total) >= 0.005)
      .sort((a, b) => b.total - a.total);
    if (!projects.length) return '<p class="empty-note">No cost recorded this month.</p>';
    const max = Math.max(...projects.map((x) => x.total), 0.0001);
    return `<ul class="proj-list">${projects
      .map((x, i) => {
        const services = [...groupBy(x.rows, "service")]
          .map(([name, srows]) => [name, sum(srows)])
          .filter(([, v]) => Math.abs(v) >= 0.005)
          .sort((a, b) => b[1] - a[1]);
        const id = `svc-${p.id}-${i}`;
        const width = Math.max(0, (x.total / max) * 100);
        return `<li>
          <button type="button" class="proj-row" aria-expanded="false" aria-controls="${id}">
            ${CHEVRON}
            <span class="proj-name">${esc(x.name)}</span>
            <span class="proj-amount">${money(x.total)}</span>
            <span class="proj-bar" aria-hidden="true"><span style="width:${width.toFixed(1)}%"></span></span>
          </button>
          <div class="services" id="${id}" hidden>
            <table><tbody>${services
              .map(([name, v]) => `<tr><td>${esc(name)}</td><td>${money(v)}</td></tr>`)
              .join("")}</tbody></table>
          </div>
        </li>`;
      })
      .join("")}</ul>`;
  }

  function renderCards() {
    const today = todayStr();
    const mStart = monthStart(today);
    const html = state.data.providers
      .filter((p) => p.status !== "not_connected")
      .map((p) => {
        let body = "";
        {
          if (p.status === "error") body += `<p class="alert">${esc(p.message || "The last refresh failed.")}</p>`;
          if (p.status === "pending")
            body += `<p class="alert alert-pending">${esc(p.message || "Waiting for the first refresh.")}</p>`;
          if (hasData(p)) {
            const rows = currentRows(p, mStart, today);
            const mtd = sum(rows);
            const forecast = forecastOf(rows, today);
            const otherBasis = sum(rows, (r) => (state.basis === "net" ? r.gross : r.net));
            const sub = [];
            if (forecast != null) sub.push(`forecast ${money(forecast)}`);
            if (Math.abs(otherBasis - mtd) >= 0.005)
              sub.push(`${state.basis === "net" ? "before" : "after"} credits ${money(otherBasis)}`);
            body += `<div class="card-figure"><span class="card-amount">${money(mtd)}</span><span class="card-sub">${sub.join(" · ")}</span></div>`;
            body += planBlock(p);
            body += projectsBlock(p, mStart, today);
          } else if (p.status === "ok") {
            body += planBlock(p);
            body += '<p class="empty-note">No cost recorded yet.</p>';
          }
        }
        const notes = (p.notes || []).map((n) => `<li>${esc(n)}</li>`).join("");
        const updated =
          (p.status === "not_connected"
            ? ""
            : p.extra && p.extra.manual
              ? `Edited ${ago(p.extra.editedAt)} in Settings. `
              : `Updated ${ago(p.fetchedAt)}. `) +
          (p.fromHistory ? `Days before ${fmtDay(p.fromHistory.until)} come from this browser's history. ` : "");
        return `<article class="card" style="--series:${seriesVar(p.id)}" aria-labelledby="card-${esc(p.id)}">
          <div class="card-head"><span class="swatch" aria-hidden="true"></span><h3 id="card-${esc(p.id)}">${esc(p.name)}</h3>${badge(p)}</div>
          ${body}
          <div class="card-foot">${updated}<details><summary>About these numbers</summary><ul>${notes}</ul></details></div>
        </article>`;
      })
      .join("");
    const waiting = state.data.providers.filter((p) => p.status === "not_connected");
    $("#cards").innerHTML =
      html ||
      (waiting.length ? "" : '<p class="empty-note">Every provider is switched off. Switch one on in Settings.</p>');

    $("#not-connected").hidden = waiting.length === 0;
    $("#not-connected").innerHTML = waiting.length
      ? `<p><span class="muted">Not connected:</span> ${waiting.map((p) => esc(p.name)).join(", ")}.</p><a class="btn btn-quiet" href="/settings">Set up in Settings</a>`
      : "";
  }

  // ---------- project cards (projects page) ----------

  const TINTS = [100, 62, 40, 26, 16];
  function tint(color, i) {
    const pct = TINTS[Math.min(i, TINTS.length - 1)];
    return pct === 100 ? color : `color-mix(in srgb, ${color} ${pct}%, var(--surface))`;
  }

  function renderProjectCards() {
    const today = todayStr();
    const mStart = monthStart(today);
    const lastKey = addMonths(today, -1).slice(0, 7);
    const providers = withData();
    const projects = new Map();
    const entry = (name) => {
      if (!projects.has(name)) projects.set(name, { name, now: [], last: [] });
      return projects.get(name);
    };
    for (const p of providers) {
      for (const r of currentRows(p, mStart, today)) entry(r.project).now.push({ p, r });
      for (const r of monthRows(p, lastKey)) entry(r.project).last.push({ p, r });
    }
    const list = [...projects.values()]
      .map((x) => ({
        ...x,
        mtd: sum(x.now.map((e) => e.r)),
        lastTotal: sum(x.last.map((e) => e.r)),
        forecast: forecastOf(
          x.now.map((e) => e.r),
          today,
        ),
      }))
      .filter((x) => Math.abs(x.mtd) >= 0.005 || Math.abs(x.lastTotal) >= 0.005)
      .sort((a, b) => b.mtd - a.mtd || b.lastTotal - a.lastTotal);

    if (!list.length) {
      $("#project-cards").innerHTML = providers.length
        ? '<p class="empty-note">No cost recorded this month or last month.</p>'
        : '<p class="empty-note">Connect a provider in Settings to see costs per project.</p>';
      return;
    }
    const lastName = fmtMonthLong(lastKey);
    $("#project-cards").innerHTML = list
      .map((x, pi) => {
        const sub = [];
        if (x.forecast != null) sub.push(`forecast ${money(x.forecast)}`);
        sub.push(`${lastName} ${money(x.lastTotal)}`);
        // Provider split for this month: one stacked bar, then one expandable row per provider.
        const byProv = [...groupBy(x.now, "p")]
          .map(([p, es]) => ({ p, rows: es.map((e) => e.r), total: sum(es.map((e) => e.r)) }))
          .filter((y) => Math.abs(y.total) >= 0.005)
          .sort((a, b) => b.total - a.total)
          // Parts of one project: tints of the project's own colour, largest part darkest. Provider
          // colours would clash with project colours, which come from the same palette.
          .map((y, i) => ({ ...y, color: tint(projectVar(x.name), i) }));
        const positive = byProv.reduce((t, y) => t + Math.max(0, y.total), 0);
        const stack = positive
          ? `<div class="split-bar" role="img" aria-label="${esc(
              byProv.map((y) => `${y.p.name} ${Math.round((Math.max(0, y.total) / positive) * 100)}%`).join(", "),
            )}">${byProv
              .filter((y) => y.total > 0)
              .map((y) => `<span style="flex-grow:${(y.total / positive).toFixed(4)};--series:${y.color}"></span>`)
              .join("")}</div>`
          : "";
        const rows = byProv
          .map((y, i) => {
            const services = [...groupBy(y.rows, "service")]
              .map(([name, srows]) => [name, sum(srows)])
              .filter(([, v]) => Math.abs(v) >= 0.005)
              .sort((a, b) => b[1] - a[1]);
            const id = `psvc-${pi}-${i}`;
            const share = positive ? Math.round((Math.max(0, y.total) / positive) * 100) : 0;
            return `<li style="--series:${y.color}">
              <button type="button" class="proj-row prov-row" aria-expanded="false" aria-controls="${id}">
                ${CHEVRON}
                <span class="proj-name"><span class="swatch" aria-hidden="true"></span>${esc(y.p.name)}</span>
                <span class="proj-amount">${money(y.total)}<span class="share">${share}%</span></span>
              </button>
              <div class="services" id="${id}" hidden>
                <table><tbody>${services
                  .map(([name, v]) => `<tr><td>${esc(name)}</td><td>${money(v)}</td></tr>`)
                  .join("")}</tbody></table>
              </div>
            </li>`;
          })
          .join("");
        const hid = `proj-${pi}`;
        return `<article class="card" style="--series:${projectVar(x.name)}" aria-labelledby="${hid}">
          <div class="card-head"><span class="swatch" aria-hidden="true"></span><h3 id="${hid}">${esc(x.name)}</h3></div>
          <div class="card-figure"><span class="card-amount">${money(x.mtd)}</span><span class="card-sub">${sub.join(" · ")}</span></div>
          ${stack}
          ${rows ? `<ul class="proj-list">${rows}</ul>` : '<p class="empty-note">No cost recorded this month.</p>'}
        </article>`;
      })
      .join("");
  }

  document.addEventListener("click", (e) => {
    const sp = e.target.closest("[data-split]");
    if (sp) {
      state.split = sp.dataset.split === "on";
      localStorage.setItem(SPLIT_KEY, state.split ? "on" : "off");
      derive();
      renderAll();
      return;
    }
    const btn = e.target.closest(".proj-row");
    if (!btn) return;
    const open = btn.getAttribute("aria-expanded") === "true";
    btn.setAttribute("aria-expanded", String(!open));
    document.getElementById(btn.getAttribute("aria-controls")).hidden = open;
  });

  // ---------- range ----------

  function currentRange() {
    const today = todayStr();
    switch (state.range) {
      case "mtd":
        return { from: monthStart(today), to: today, gran: "day", label: "This month" };
      case "lastmonth": {
        const from = addMonths(today, -1);
        return { from, to: monthEnd(from), gran: "day", label: fmtMonthLong(from) };
      }
      case "90d":
        return { from: addDays(today, -89), to: today, gran: "day", label: "Last 90 days" };
      case "12m":
        return { from: addMonths(today, -11), to: today, gran: "month", label: "Last 12 months" };
      case "custom":
        return {
          from: state.customFrom,
          to: state.customTo,
          gran: "day",
          label: `${fmtDay(state.customFrom)} to ${fmtDay(state.customTo)}`,
        };
      default:
        return { from: addDays(today, -29), to: today, gran: "day", label: "Last 30 days" };
    }
  }

  function buckets(range) {
    const out = [];
    if (range.gran === "month") {
      for (let m = monthStart(range.from); m <= range.to; m = addMonths(m, 1)) out.push(m.slice(0, 7));
    } else {
      for (let d = range.from; d <= range.to; d = addDays(d, 1)) out.push(d);
    }
    return out;
  }

  /** Providers that can be shown at this granularity: monthly-only ones only by month. */
  function chartProviders(range) {
    return withData().filter((p) => range.gran === "month" || !p.monthlyOnly);
  }
  function monthlyOnlyNote(range) {
    const left =
      range.gran === "day"
        ? withData()
            .filter((p) => p.monthlyOnly)
            .map((p) => p.name)
        : [];
    return left.length
      ? `${left.join(" and ")} ${left.length > 1 ? "report" : "reports"} whole months only. Pick a 12-month range to include ${left.length > 1 ? "them" : "it"}.`
      : "";
  }

  /** Matrix of values: series (providers) × buckets. */
  function matrix(range) {
    const keys = buckets(range);
    const providers = chartProviders(range);
    const series = providers.map((p) => {
      const values = keys.map((k) => (range.gran === "month" ? sum(monthRows(p, k)) : 0));
      if (range.gran === "day") {
        const idx = new Map(keys.map((k, i) => [k, i]));
        for (const r of dailyIn(p, range.from, range.to)) {
          const i = idx.get(r.date);
          if (i !== undefined) values[i] += val(r);
        }
      }
      return { id: p.id, name: p.name, values, color: seriesVar(p.id) };
    });
    return foldOther(keys, series, (s) => (slotOf.get(s.id) || 0) > 0, range.gran, "provider");
  }

  /** More than six series: fold the ones without a colour slot into one gray "Other" series. */
  function foldOther(keys, series, hasSlot, gran, by) {
    const named = series.filter(hasSlot);
    const rest = series.filter((s) => !hasSlot(s));
    if (rest.length) {
      named.push({
        id: "other",
        name: rest.length === 1 ? rest[0].name : `Other (${rest.length})`,
        values: keys.map((_, i) => rest.reduce((t, s) => t + s.values[i], 0)),
        color: "var(--s-other)",
      });
    }
    return { keys, series: named, gran, by };
  }

  /** Matrix of values: series (projects, across every provider) × buckets. */
  function projectMatrix(range) {
    const keys = buckets(range);
    const idx = new Map(keys.map((k, i) => [k, i]));
    const byProject = new Map();
    for (const p of chartProviders(range)) {
      const rows = range.gran === "month" ? keys.flatMap((k) => monthRows(p, k)) : dailyIn(p, range.from, range.to);
      for (const r of rows) {
        const i = idx.get(range.gran === "month" ? r.date.slice(0, 7) : r.date);
        if (i === undefined) continue;
        if (!byProject.has(r.project)) byProject.set(r.project, new Array(keys.length).fill(0));
        byProject.get(r.project)[i] += val(r);
      }
    }
    const series = [...byProject]
      .filter(([, values]) => values.some((v) => Math.abs(v) >= 0.005))
      .map(([name, values]) => ({ id: name, name, values, color: projectVar(name) }))
      // Fixed order (by slot, then name) so stacks keep their place as the range changes.
      .sort(
        (a, b) => (projectSlotOf.get(a.id) || 99) - (projectSlotOf.get(b.id) || 99) || a.name.localeCompare(b.name),
      );
    return foldOther(keys, series, (s) => (projectSlotOf.get(s.id) || 0) > 0, range.gran, "project");
  }

  function coverageNote(range) {
    if (range.gran === "month") return "";
    const late = withData().filter((p) => p.dailyFrom && p.dailyFrom > range.from);
    if (!late.length) return "";
    return late.map((p) => `${p.name} daily data starts ${fmtDay(p.dailyFrom)}`).join("; ") + ".";
  }

  // ---------- chart ----------

  function niceScale(max) {
    if (max <= 0) return { max: 1, step: 0.25 };
    const rough = max / 4;
    const pow = Math.pow(10, Math.floor(Math.log10(rough)));
    const step = [1, 2, 2.5, 5, 10].map((m) => m * pow).find((s) => s >= rough);
    return { max: Math.ceil(max / step) * step, step };
  }

  function roundedTop(x, y, w, h, r) {
    if (h <= 0) return "";
    r = Math.min(r, h, w / 2);
    return `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`;
  }

  function renderChart() {
    const range = currentRange();
    const m = PAGE === "projects" ? projectMatrix(range) : matrix(range);
    state.chart = m;
    const el = $("#chart");
    const totals = m.keys.map((_, i) => m.series.reduce((t, s) => t + s.values[i], 0));
    const grand = totals.reduce((a, b) => a + b, 0);

    $("#range-total").textContent = money(grand);
    $("#range-caption").textContent =
      `${range.label}, ${state.basis === "net" ? "after" : "before"} credits. ${coverageNote(range)} ${monthlyOnlyNote(range)}`.trim();
    $("#legend").innerHTML = m.series
      .map((s) => `<li><span class="swatch" style="--series:${s.color}" aria-hidden="true"></span>${esc(s.name)}</li>`)
      .join("");

    if (!m.series.length) {
      el.innerHTML = `<div class="chart-empty">${
        withData().length ? "No cost recorded in this range." : "Connect a provider to see costs over time."
      }</div>`;
      $("#chart-table").innerHTML = "";
      return;
    }

    const width = Math.max(el.clientWidth, 280);
    const height = 280;
    const pad = { top: 8, right: 4, bottom: 26, left: 52 };
    const iw = width - pad.left - pad.right;
    const ih = height - pad.top - pad.bottom;
    // Stacks use positive values only; credits can push a day's net below zero.
    const stackTotals = m.keys.map((_, i) => m.series.reduce((t, s) => t + Math.max(0, s.values[i]), 0));
    const scale = niceScale(Math.max(...stackTotals));
    const y = (v) => pad.top + ih - (v / scale.max) * ih;
    const band = iw / m.keys.length;
    const barW = Math.max(2, Math.min(24, band * 0.62));
    const GAP = 2;

    let grid = "";
    for (let v = 0; v <= scale.max + 1e-9; v += scale.step) {
      const yy = Math.round(y(v)) + 0.5;
      grid += `<line x1="${pad.left}" x2="${width - pad.right}" y1="${yy}" y2="${yy}"/>`;
      grid += `<text x="${pad.left - 8}" y="${yy + 4}" text-anchor="end">${axisMoney(v)}</text>`;
    }

    // x labels: about 7 evenly spaced
    const every = Math.max(1, Math.ceil(m.keys.length / 7));
    let xl = "";
    m.keys.forEach((k, i) => {
      if (i % every !== 0 && i !== m.keys.length - 1) return;
      if (i === m.keys.length - 1 && i % every !== 0 && m.keys.length - 1 - (i - (i % every)) < every / 2) return;
      const cx = pad.left + band * i + band / 2;
      xl += `<text x="${cx}" y="${height - 6}" text-anchor="middle">${m.gran === "month" ? fmtMonth(k) : fmtDay(k)}</text>`;
    });

    let cols = "";
    m.keys.forEach((k, i) => {
      const x = pad.left + band * i + (band - barW) / 2;
      let base = 0;
      const segs = [];
      m.series.forEach((s) => {
        const v = Math.max(0, s.values[i]);
        if (v <= 0) return;
        segs.push({ s, from: base, to: base + v });
        base += v;
      });
      let paths = "";
      segs.forEach((seg, j) => {
        const top = y(seg.to);
        const bottom = y(seg.from);
        const isTop = j === segs.length - 1;
        let h = bottom - top - (j > 0 ? GAP : 0);
        if (h < 1) h = 1;
        const yTop = bottom - (j > 0 ? GAP : 0) - h;
        paths += isTop
          ? `<path d="${roundedTop(x, yTop, barW, h, 4)}" style="fill:${seg.s.color}"/>`
          : `<rect x="${x}" y="${yTop}" width="${barW}" height="${h}" style="fill:${seg.s.color}"/>`;
      });
      cols += `<g class="col" data-i="${i}">${paths}</g>`;
    });

    el.innerHTML = `<svg viewBox="0 0 ${width} ${height}" role="img" tabindex="0"
        aria-label="Stacked columns: cost per ${m.gran} by ${m.by}, ${esc(range.label)}. Total ${esc(money(grand))}. Use the arrow keys to read each ${m.gran}.">
      <g class="grid axis">${grid}</g>
      <g class="axis">${xl}</g>
      <g>${cols}</g>
      <rect class="hit" x="${pad.left}" y="0" width="${iw}" height="${height}" fill="transparent"/>
    </svg>`;
    state.activeIndex = -1;
    const svg = el.querySelector("svg");
    const pick = (clientX) => {
      const rect = svg.getBoundingClientRect();
      const sx = ((clientX - rect.left) / rect.width) * width;
      const i = Math.floor((sx - pad.left) / band);
      return i >= 0 && i < m.keys.length ? i : -1;
    };
    svg.addEventListener("pointermove", (e) => setActive(pick(e.clientX), { band, padLeft: pad.left, width }));
    svg.addEventListener("pointerleave", () => setActive(-1));
    svg.addEventListener("keydown", (e) => {
      if (e.key !== "ArrowLeft" && e.key !== "ArrowRight" && e.key !== "Home" && e.key !== "End") return;
      e.preventDefault();
      let i = state.activeIndex;
      if (e.key === "Home") i = 0;
      else if (e.key === "End") i = m.keys.length - 1;
      else
        i = i < 0 ? m.keys.length - 1 : Math.min(m.keys.length - 1, Math.max(0, i + (e.key === "ArrowRight" ? 1 : -1)));
      setActive(i, { band, padLeft: pad.left, width });
    });
    svg.addEventListener("blur", () => setActive(-1));

    renderChartTable(m, totals);
  }

  function setActive(i, geo) {
    const el = $("#chart");
    const tip = $("#tooltip");
    if (i === state.activeIndex) return;
    state.activeIndex = i;
    el.querySelectorAll(".col.is-active").forEach((n) => n.classList.remove("is-active"));
    if (i < 0) {
      el.classList.remove("has-active");
      tip.hidden = true;
      return;
    }
    el.classList.add("has-active");
    const col = el.querySelector(`.col[data-i="${i}"]`);
    if (col) col.classList.add("is-active");
    const m = state.chart;
    const k = m.keys[i];
    const total = m.series.reduce((t, s) => t + s.values[i], 0);
    tip.innerHTML =
      `<p class="tt-title">${m.gran === "month" ? fmtMonth(k) : fmtDay(k)}</p>` +
      m.series
        .map(
          (s) =>
            `<p class="tt-row"><span class="swatch" style="--series:${s.color}"></span><span>${esc(s.name)}</span><span>${money(s.values[i])}</span></p>`,
        )
        .join("") +
      `<p class="tt-row tt-total"><span>Total</span><span>${money(total)}</span></p>`;
    tip.hidden = false;
    // Position inside the panel, beside the active column.
    const panel = el.closest(".panel");
    const svg = el.querySelector("svg");
    const pr = panel.getBoundingClientRect();
    const sr = svg.getBoundingClientRect();
    const ratio = sr.width / geo.width;
    const colX = sr.left - pr.left + (geo.padLeft + geo.band * i + geo.band / 2) * ratio;
    const tw = tip.offsetWidth;
    let left = colX + 14;
    if (left + tw > pr.width - 8) left = colX - tw - 14;
    tip.style.left = Math.max(8, left) + "px";
    tip.style.top = sr.top - pr.top + 8 + "px";
  }

  function renderChartTable(m, totals) {
    const head = `<tr><th scope="col">${m.gran === "month" ? "Month" : "Day"}</th>${m.series
      .map((s) => `<th scope="col">${esc(s.name)}</th>`)
      .join("")}<th scope="col">Total</th></tr>`;
    const body = m.keys
      .map((k, i) => {
        const cells = m.series
          .map((s) => `<td class="${Math.abs(s.values[i]) < 0.005 ? "zero" : ""}">${money(s.values[i])}</td>`)
          .join("");
        return `<tr><th scope="row">${m.gran === "month" ? fmtMonth(k) : fmtDay(k)}</th>${cells}<td>${money(totals[i])}</td></tr>`;
      })
      .reverse()
      .join("");
    $("#chart-table").innerHTML = `<table class="data"><thead>${head}</thead><tbody>${body}</tbody></table>`;
  }

  // ---------- projects table ----------

  function renderProjects() {
    const range = currentRange();
    const providers = chartProviders(range);
    $("#projects-caption").textContent = `${range.label}, ${state.basis === "net" ? "after" : "before"} credits`;
    if (!providers.length) {
      $("#projects-table").innerHTML = '<p class="empty-note">Connect a provider to see costs per project.</p>';
      return;
    }
    const perProvider = providers.map((p) => {
      const rows =
        range.gran === "month" ? buckets(range).flatMap((k) => monthRows(p, k)) : dailyIn(p, range.from, range.to);
      const m = new Map();
      for (const r of rows) m.set(r.project, (m.get(r.project) || 0) + val(r));
      return { p, m };
    });
    const names = new Set();
    perProvider.forEach(({ m }) => m.forEach((v, k) => Math.abs(v) >= 0.005 && names.add(k)));
    const rows = [...names]
      .map((name) => {
        const cells = perProvider.map(({ m }) => m.get(name) || 0);
        return { name, cells, total: cells.reduce((a, b) => a + b, 0) };
      })
      .sort((a, b) => b.total - a.total);
    if (!rows.length) {
      $("#projects-table").innerHTML = '<p class="empty-note">No cost recorded in this range.</p>';
      return;
    }
    const colTotals = perProvider.map((_, j) => rows.reduce((t, r) => t + r.cells[j], 0));
    const grand = colTotals.reduce((a, b) => a + b, 0);
    const head = `<tr><th scope="col">Project</th>${providers
      .map(
        (p) =>
          `<th scope="col"><span class="th-key"><span class="swatch" style="--series:${seriesVar(p.id)}" aria-hidden="true"></span>${esc(p.name)}</span></th>`,
      )
      .join("")}<th scope="col">Total</th></tr>`;
    const body = rows
      .map(
        (r) =>
          `<tr><th scope="row">${esc(r.name)}</th>${r.cells
            .map((v) => `<td class="${Math.abs(v) < 0.005 ? "zero" : ""}">${money(v)}</td>`)
            .join("")}<td>${money(r.total)}</td></tr>`,
      )
      .join("");
    const foot = `<tr><td>Total</td>${colTotals.map((v) => `<td>${money(v)}</td>`).join("")}<td>${money(grand)}</td></tr>`;
    $("#projects-table").innerHTML =
      `<table class="data"><thead>${head}</thead><tbody>${body}</tbody><tfoot>${foot}</tfoot></table>`;
  }

  // ---------- controls ----------

  function setPressed(container, attr, value) {
    container
      .querySelectorAll(`[${attr}]`)
      .forEach((b) => b.setAttribute("aria-pressed", String(b.getAttribute(attr) === value)));
  }

  function syncRangeInputs() {
    const r = currentRange();
    const from = $("#range-from");
    const to = $("#range-to");
    const today = todayStr();
    const earliest = withData()
      .map((p) => p.dailyFrom)
      .filter(Boolean)
      .sort()[0];
    from.max = to.max = today;
    if (earliest) from.min = to.min = earliest;
    from.value = r.gran === "month" ? monthStart(r.from) : r.from;
    to.value = r.to;
  }

  function renderAll() {
    if (!state.data) return;
    renderSplitLine();
    renderSummary();
    if (PAGE === "projects") {
      renderProjectCards();
      renderChart();
    } else {
      renderCards();
      renderChart();
      renderProjects();
    }
    syncRangeInputs();
    $("#logout").hidden = state.data.authMode !== "password";
  }

  function status(msg, isError) {
    const el = $("#status");
    el.textContent = msg || "";
    el.classList.toggle("is-error", Boolean(isError));
  }

  async function load() {
    try {
      const res = await fetch("/api/data", { headers: { Accept: "application/json" }, credentials: "same-origin" });
      if (res.status === 401) {
        location.href = "/login";
        return;
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      state.data = await res.json();
      // Fills in days providers no longer return from this browser's own history (history.js).
      state.raw = window.ccmHistory ? window.ccmHistory.merge(state.data.providers) : state.data.providers;
      state.data.providers = state.raw;
      assignSlots();
      assignProjectSlots();
      derive();
      renderAll();
      const oldest = state.data.providers
        .filter((p) => p.status === "ok")
        .map((p) => p.fetchedAt)
        .sort()[0];
      status(oldest ? `Data updated ${ago(oldest)}.` : "");
    } catch (err) {
      status(`Could not load cost data (${err.message}).`, true);
    }
  }

  async function postRefresh(body) {
    const res = await fetch("/api/refresh", {
      method: "POST",
      headers: { "X-Requested-With": "ccm", "Content-Type": "application/json" },
      credentials: "same-origin",
      body: JSON.stringify(body),
    });
    const out = await res.json().catch(() => ({}));
    if (!res.ok && res.status !== 429) throw new Error(out.error || `HTTP ${res.status}`);
    return { status: res.status, body: out };
  }

  // One request per provider: each runs in its own Worker invocation (see handleRefresh).
  async function refresh() {
    const btn = $("#refresh");
    btn.disabled = true;
    btn.textContent = "Refreshing…";
    try {
      const { body } = await postRefresh({});
      const ids = body.ids || [];
      if (!ids.length) {
        status("Everything was refreshed in the last few minutes. AWS and Azure refresh at most every 11 hours.");
        return;
      }
      const names = new Map(state.data.providers.map((p) => [p.id, p.name]));
      const failed = [];
      for (let i = 0; i < ids.length; i++) {
        status(`Refreshing ${names.get(ids[i]) || ids[i]} (${i + 1} of ${ids.length})…`);
        const r = await postRefresh({ id: ids[i] });
        if (r.body.status === "error") failed.push(names.get(ids[i]) || ids[i]);
      }
      await load();
      status(failed.length ? `Refreshed. Failed: ${failed.join(", ")}.` : "Refreshed just now.", failed.length > 0);
    } catch (err) {
      status(`Refresh failed (${err.message}).`, true);
    } finally {
      btn.disabled = false;
      btn.textContent = "Refresh";
    }
  }

  function applyThemeLabel() {
    const t = localStorage.getItem("ccm-theme") || "system";
    const label = { system: "System", light: "Light", dark: "Dark" }[t];
    const btn = $("#theme");
    btn.textContent = label;
    btn.setAttribute("aria-label", `Colour theme: ${label}. Change theme`);
  }

  function init() {
    document.querySelector(".topbar-controls .segmented").addEventListener("click", (e) => {
      const b = e.target.closest("[data-basis]");
      if (!b) return;
      state.basis = b.dataset.basis;
      setPressed(e.currentTarget, "data-basis", state.basis);
      renderAll();
    });
    $("#range-presets").addEventListener("click", (e) => {
      const b = e.target.closest("[data-range]");
      if (!b) return;
      state.range = b.dataset.range;
      setPressed(e.currentTarget, "data-range", state.range);
      renderChart();
      if (PAGE !== "projects") renderProjects();
      syncRangeInputs();
    });
    const onCustom = () => {
      const from = $("#range-from").value;
      const to = $("#range-to").value;
      if (!from || !to || from > to || daysBetween(from, to) > 400) return;
      state.range = "custom";
      state.customFrom = from;
      state.customTo = to;
      setPressed($("#range-presets"), "data-range", "custom");
      renderChart();
      if (PAGE !== "projects") renderProjects();
    };
    $("#range-from").addEventListener("change", onCustom);
    $("#range-to").addEventListener("change", onCustom);
    $("#refresh").addEventListener("click", refresh);
    $("#theme").addEventListener("click", () => {
      const order = ["system", "light", "dark"];
      const cur = localStorage.getItem("ccm-theme") || "system";
      const next = order[(order.indexOf(cur) + 1) % order.length];
      if (next === "system") {
        localStorage.removeItem("ccm-theme");
        document.documentElement.removeAttribute("data-theme");
      } else {
        localStorage.setItem("ccm-theme", next);
        document.documentElement.setAttribute("data-theme", next);
      }
      applyThemeLabel();
    });
    let resizeTimer;
    window.addEventListener("resize", () => {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => state.data && renderChart(), 150);
    });
    applyThemeLabel();
    load();
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
