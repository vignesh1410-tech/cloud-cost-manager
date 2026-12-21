// Settings page: switch providers on or off and see which secrets each one needs.
"use strict";

(function () {
  const $ = (sel) => document.querySelector(sel);
  const state = { data: null, filter: "all", open: new Set(), rules: [], projects: [], dirty: false, subs: [] };

  const CATEGORIES = [
    ["cloud", "Cloud"],
    ["ai", "AI APIs"],
    ["platform", "Developer platforms"],
    ["communications", "Communications"],
  ];

  function esc(s) {
    return String(s).replace(
      /[&<>"']/g,
      (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c],
    );
  }

  const rel = new Intl.RelativeTimeFormat("en", { numeric: "auto" });
  function ago(iso) {
    const s = Math.round((new Date(iso).getTime() - Date.now()) / 1000);
    const abs = Math.abs(s);
    if (abs < 3600) return rel.format(Math.round(s / 60), "minute");
    if (abs < 86400) return rel.format(Math.round(s / 3600), "hour");
    return rel.format(Math.round(s / 86400), "day");
  }

  function status(msg, isError) {
    const el = $("#status");
    el.textContent = msg || "";
    el.classList.toggle("is-error", Boolean(isError));
  }

  function badge(p) {
    if (!p.configured) return '<span class="badge">Not connected</span>';
    if (p.status === "ok") return '<span class="badge badge-ok">Live</span>';
    if (p.status === "error") return '<span class="badge badge-error">Refresh failed</span>';
    return '<span class="badge badge-pending">Waiting for data</span>';
  }

  /** "Sign in with ..." line for providers that accept account sign-in. */
  function signin(p) {
    const o = p.oauth;
    if (!o) return "";
    const others = state.data.providers.filter((x) => x.oauth && x.oauth.group === o.group && x.id !== p.id);
    const also = others.length ? ` Also connects ${others.map((x) => esc(x.name)).join(", ")}.` : "";
    if (o.connected) {
      return `<p class="signin">Signed in${o.label ? ` as <strong>${esc(o.label)}</strong>` : ""} with ${esc(o.name)}${
        p.via === "key" ? " (the API key is used while it is set)" : ""
      }. <button type="button" class="link-btn" data-disconnect="${esc(o.group)}" data-name="${esc(o.name)}">Sign out</button></p>`;
    }
    if (o.available && p.via !== "key") {
      return `<p class="signin"><a class="btn" href="/oauth/start/${esc(o.group)}">Sign in with ${esc(o.name)}</a>
        <span class="muted">Read-only access to billing.${also}</span></p>`;
    }
    return "";
  }

  function row(p) {
    const missing = p.secrets.filter((s) => s.required && !s.set);
    const chips = p.secrets
      .map(
        (s) =>
          `<li class="secret ${s.set ? "is-set" : ""}"><code>${esc(s.name)}</code><span>${
            s.set ? "Set" : s.required ? "Missing" : "Optional"
          }</span></li>`,
      )
      .join("");
    const cmds = (missing.length ? missing : p.secrets.filter((s) => s.required))
      .map((s) => `npx wrangler secret put ${s.name}`)
      .join("\n");
    const meta = [];
    if (p.lastRefresh) meta.push(`Updated ${ago(p.lastRefresh)}`);
    meta.push(p.schedule === "twice_daily" ? "Refreshed every 12 hours" : "Refreshed every 3 hours");
    const open = state.open.has(p.id) ? " open" : "";
    return `<li class="prov ${p.enabled ? "" : "is-off"}" data-id="${esc(p.id)}">
      <div class="prov-main">
        <div class="prov-title">
          <h3 id="prov-${esc(p.id)}">${esc(p.name)}</h3>
          ${badge(p)}
        </div>
        <button type="button" class="switch" role="switch" aria-checked="${p.enabled}" aria-label="Show and refresh ${esc(p.name)}" data-toggle="${esc(p.id)}">
          <span class="switch-label" aria-hidden="true">${p.enabled ? "On" : "Off"}</span>
        </button>
      </div>
      ${p.message ? `<p class="alert">${esc(p.message)}</p>` : ""}
      ${signin(p)}
      ${p.via === "oauth" ? "" : `<ul class="secrets" aria-label="Secrets">${chips}</ul>`}
      <details${open} data-details="${esc(p.id)}">
        <summary>${p.configured ? "Details" : "How to connect"}</summary>
        <div class="prov-setup">
          <p>${esc(p.hint)}</p>
          <pre>${esc(cmds)}</pre>
          <p class="muted">Run in the project folder. ${meta.join(". ")}.</p>
          <ul class="notes">${p.notes.map((n) => `<li>${esc(n)}</li>`).join("")}</ul>
          ${
            p.oauth && !p.oauth.available
              ? `<p>Or sign in with your ${esc(p.oauth.name)} account instead of a key: register an app once, as the guide shows.</p>`
              : ""
          }
          <p><a href="/guide#p-${esc(p.id)}">Step-by-step guide</a> · <a href="${esc(p.docs)}" target="_blank" rel="noopener noreferrer">Provider documentation</a></p>
        </div>
      </details>
    </li>`;
  }

  function render() {
    const all = state.data.providers;
    const shown = all.filter((p) =>
      state.filter === "connected" ? p.configured : state.filter === "missing" ? !p.configured : true,
    );
    const connected = all.filter((p) => p.configured).length;
    const off = all.filter((p) => !p.enabled).length;
    status(`${connected} of ${all.length} connected${off ? `, ${off} switched off` : ""}.`);
    $("#groups").innerHTML =
      CATEGORIES.map(([key, label]) => {
        const items = shown.filter((p) => p.category === key);
        if (!items.length) return "";
        return `<section class="prov-group" aria-labelledby="cat-${key}">
        <h2 id="cat-${key}">${label}</h2>
        <ul class="prov-list">${items.map(row).join("")}</ul>
      </section>`;
      }).join("") || '<p class="empty-note">Nothing to show.</p>';
  }

  async function load() {
    try {
      const res = await fetch("/api/settings", { credentials: "same-origin" });
      if (res.status === 401) {
        location.href = "/login";
        return;
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      state.data = await res.json();
      $("#logout").hidden = state.data.authMode !== "password";
      render();
      // Back from a provider's sign-in page: say how it went, then tidy the address.
      const signinResult = new URLSearchParams(location.search).get("signin");
      if (signinResult === "ok")
        status("Signed in. Costs appear after the next refresh, within 10 minutes, or press Refresh on the dashboard.");
      if (signinResult) history.replaceState(null, "", location.pathname + location.hash);
    } catch (err) {
      status(`Could not load settings (${err.message}).`, true);
    }
  }

  async function toggle(id, btn) {
    const p = state.data.providers.find((x) => x.id === id);
    const next = !p.enabled;
    btn.disabled = true;
    try {
      const res = await fetch("/api/settings", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json", "X-Requested-With": "ccm" },
        body: JSON.stringify({ id, enabled: next }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
      state.data = body;
      render();
      status(`${p.name} switched ${next ? "on" : "off"}.`);
      const again = document.querySelector(`[data-toggle="${CSS.escape(id)}"]`);
      if (again) again.focus();
    } catch (err) {
      btn.disabled = false;
      status(`Could not change ${p.name} (${err.message}).`, true);
    }
  }

  async function disconnect(group, name, btn) {
    if (!confirm(`Sign out of ${name}? The costs read with this sign-in are deleted from the dashboard.`)) return;
    btn.disabled = true;
    try {
      const res = await fetch("/api/oauth/disconnect", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json", "X-Requested-With": "ccm" },
        body: JSON.stringify({ group }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
      state.data = body;
      render();
      status(`Signed out of ${name}.`);
    } catch (err) {
      btn.disabled = false;
      status(`Could not sign out of ${name} (${err.message}).`, true);
    }
  }

  // ---------- shared-cost rules ----------

  function sharedStatus(msg, isError) {
    const el = $("#shared-status");
    el.textContent = msg || "";
    el.classList.toggle("is-error", Boolean(isError));
  }

  function providerOptions(selected) {
    const list = (state.data ? state.data.providers : []).filter((p) => p.configured);
    const opts = [`<option value="*"${selected === "*" ? " selected" : ""}>every provider</option>`].concat(
      list.map(
        (p) => `<option value="${esc(p.id)}"${selected === p.id ? " selected" : ""}>${esc(p.name)} only</option>`,
      ),
    );
    // Keep a rule's provider visible even if it is no longer connected.
    if (selected !== "*" && !list.some((p) => p.id === selected)) {
      opts.push(`<option value="${esc(selected)}" selected>${esc(selected)} only</option>`);
    }
    return opts.join("");
  }

  function renderRules() {
    $("#project-names").innerHTML = state.projects.map((n) => `<option value="${esc(n)}"></option>`).join("");
    if (!state.rules.length) {
      $("#rules").innerHTML =
        '<li class="rules-empty muted">No rules. Shared costs show as their own projects, for example Unassigned.</li>';
      return;
    }
    $("#rules").innerHTML = state.rules
      .map((r, i) => {
        const n = i + 1;
        const targets =
          r.method === "fixed"
            ? `<fieldset class="targets"><legend>Percent of the cost for each project</legend>
                ${r.targets
                  .map(
                    (t, j) => `<div class="target">
                      <label class="visually-hidden" for="t-${i}-${j}">Project ${j + 1} of rule ${n}</label>
                      <input id="t-${i}-${j}" list="project-names" value="${esc(t.project)}" data-rule="${i}" data-target="${j}" data-field="project" placeholder="Project" autocomplete="off" />
                      <label class="visually-hidden" for="p-${i}-${j}">Percent for project ${j + 1} of rule ${n}</label>
                      <span class="pct"><input id="p-${i}-${j}" type="number" inputmode="decimal" min="0" max="100" step="any" value="${esc(t.pct)}" data-rule="${i}" data-target="${j}" data-field="pct" />%</span>
                      <button type="button" class="btn btn-quiet" data-remove-target="${i}:${j}" aria-label="Remove project ${j + 1} from rule ${n}">Remove</button>
                    </div>`,
                  )
                  .join("")}
                <p class="target-foot"><button type="button" class="link-btn" data-add-target="${i}">Add a project</button><span class="muted" id="sum-${i}"></span></p>
              </fieldset>`
            : '<p class="muted rule-help">Each month is split in proportion to what each project cost at that provider (or across all providers, when that provider has no project costs that month).</p>';
        return `<li class="rule">
          <div class="rule-line">
            <label for="src-${i}">Split</label>
            <input id="src-${i}" list="project-names" value="${esc(r.source)}" data-rule="${i}" data-field="source" placeholder="Unassigned" autocomplete="off" />
            <label for="prov-${i}">from</label>
            <select id="prov-${i}" data-rule="${i}" data-field="provider">${providerOptions(r.provider)}</select>
            <label for="meth-${i}">by</label>
            <select id="meth-${i}" data-rule="${i}" data-field="method">
              <option value="proportional"${r.method === "proportional" ? " selected" : ""}>each project's own spend</option>
              <option value="fixed"${r.method === "fixed" ? " selected" : ""}>fixed percents</option>
            </select>
            <button type="button" class="btn btn-quiet rule-remove" data-remove-rule="${i}" aria-label="Remove rule ${n}">Remove rule</button>
          </div>
          ${targets}
        </li>`;
      })
      .join("");
    state.rules.forEach((_, i) => updateSum(i));
  }

  function updateSum(i) {
    const r = state.rules[i];
    const el = document.getElementById(`sum-${i}`);
    if (!el || r.method !== "fixed") return;
    const total = r.targets.reduce((t, x) => t + (Number(x.pct) || 0), 0);
    el.textContent = `Total ${Math.round(total * 100) / 100}%${Math.abs(total - 100) > 0.01 ? " (must be 100%)" : ""}`;
  }

  function toPayload() {
    return state.rules.map((r) => {
      const out = { source: r.source.trim(), provider: r.provider, method: r.method };
      if (r.method === "fixed") {
        out.shares = {};
        for (const t of r.targets) {
          const name = t.project.trim();
          if (name) out.shares[name] = (out.shares[name] || 0) + Number(t.pct);
        }
      }
      return out;
    });
  }

  function fromStored(rules) {
    return rules.map((r) => ({
      source: r.source,
      provider: r.provider,
      method: r.method,
      targets:
        r.method === "fixed"
          ? Object.entries(r.shares || {}).map(([project, pct]) => ({ project, pct: String(pct) }))
          : [
              { project: "", pct: "50" },
              { project: "", pct: "50" },
            ],
    }));
  }

  async function loadShared() {
    try {
      const res = await fetch("/api/data", { credentials: "same-origin" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      const names = new Set();
      for (const p of data.providers) {
        for (const r of (p.daily || []).concat(p.monthly || [])) names.add(r.project);
      }
      state.projects = [...names].sort((a, b) => a.localeCompare(b));
      state.rules = fromStored((data.allocation && data.allocation.rules) || []);
      renderRules();
    } catch (err) {
      sharedStatus(`Could not load the rules (${err.message}).`, true);
    }
  }

  async function saveRules(e) {
    e.preventDefault();
    const btn = $("#save-rules");
    btn.disabled = true;
    try {
      const res = await fetch("/api/allocation", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json", "X-Requested-With": "ccm" },
        body: JSON.stringify({ rules: toPayload() }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
      state.rules = fromStored(body.rules);
      state.dirty = false;
      renderRules();
      sharedStatus(
        body.rules.length
          ? `Saved ${body.rules.length} ${body.rules.length === 1 ? "rule" : "rules"}. The dashboard and Projects page now split these costs.`
          : "Saved. No shared costs are split.",
      );
    } catch (err) {
      sharedStatus(`Not saved: ${err.message}`, true);
    } finally {
      btn.disabled = false;
    }
  }

  function onRuleInput(e) {
    const el = e.target;
    if (!el.dataset || el.dataset.rule === undefined) return;
    const r = state.rules[Number(el.dataset.rule)];
    const field = el.dataset.field;
    state.dirty = true;
    if (el.dataset.target !== undefined) {
      r.targets[Number(el.dataset.target)][field] = el.value;
      updateSum(Number(el.dataset.rule));
      return;
    }
    r[field] = el.value;
    if (field === "method" && e.type === "change") {
      renderRules();
      document.getElementById(`meth-${el.dataset.rule}`).focus();
    }
  }

  // ---------- subscriptions ----------

  const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
  const todayIso = () => new Date().toISOString().slice(0, 10);

  function subsStatus(msg, isError) {
    const el = $("#subs-status");
    el.textContent = msg || "";
    el.classList.toggle("is-error", Boolean(isError));
  }

  function subCost(s) {
    const n = Number(s.amount);
    if (!(n > 0)) return "";
    return s.period === "year" ? `${usd.format(n / 12)} a month` : `${usd.format(n * 12)} a year`;
  }

  function renderSubs() {
    if (!state.subs.length) {
      $("#subs").innerHTML =
        '<li class="rules-empty muted">No subscriptions. Add the fixed costs that have no billing API.</li>';
      return;
    }
    $("#subs").innerHTML = state.subs
      .map((s, i) => {
        const n = i + 1;
        const field = (id, label, input) =>
          `<div class="sub-field"><label for="${id}-${i}">${label}</label>${input}</div>`;
        return `<li class="rule">
          <div class="sub-line">
            ${field("sn", "Name", `<input id="sn-${i}" value="${esc(s.name)}" data-sub="${i}" data-field="name" maxlength="60" placeholder="Apple Developer" autocomplete="off" />`)}
            ${field("sp", "Project", `<input id="sp-${i}" list="project-names" value="${esc(s.project)}" data-sub="${i}" data-field="project" maxlength="100" placeholder="Unassigned" autocomplete="off" />`)}
            ${field("sa", "Price (USD)", `<span class="money-in">$<input id="sa-${i}" type="number" inputmode="decimal" min="0" step="any" value="${esc(s.amount)}" data-sub="${i}" data-field="amount" /></span>`)}
            ${field(
              "sr",
              "Billed",
              `<select id="sr-${i}" data-sub="${i}" data-field="period">
                <option value="month"${s.period === "month" ? " selected" : ""}>per month</option>
                <option value="year"${s.period === "year" ? " selected" : ""}>per year</option>
              </select>`,
            )}
            ${field("ss", "Starts", `<input id="ss-${i}" type="date" value="${esc(s.since)}" data-sub="${i}" data-field="since" />`)}
            ${field("su", "Ends (optional)", `<input id="su-${i}" type="date" value="${esc(s.until)}" data-sub="${i}" data-field="until" />`)}
            <button type="button" class="btn btn-quiet rule-remove" data-remove-sub="${i}" aria-label="Remove subscription ${n}${s.name ? ` (${esc(s.name)})` : ""}">Remove</button>
          </div>
          <p class="sub-cost" id="sc-${i}">${subCost(s)}</p>
        </li>`;
      })
      .join("");
  }

  function subsFromStored(items) {
    return items.map((s) => ({
      name: s.name,
      project: s.project || "",
      amount: String(s.amount),
      period: s.period,
      since: s.since,
      until: s.until || "",
    }));
  }

  async function loadSubs() {
    try {
      const res = await fetch("/api/subscriptions", { credentials: "same-origin" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      state.subs = subsFromStored((await res.json()).items || []);
      renderSubs();
    } catch (err) {
      subsStatus(`Could not load the subscriptions (${err.message}).`, true);
    }
  }

  async function saveSubs(e) {
    e.preventDefault();
    const btn = $("#save-subs");
    btn.disabled = true;
    try {
      const items = state.subs.map((s) => ({
        name: s.name.trim(),
        project: s.project.trim(),
        amount: Number(s.amount),
        period: s.period,
        since: s.since,
        until: s.until || undefined,
      }));
      const res = await fetch("/api/subscriptions", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json", "X-Requested-With": "ccm" },
        body: JSON.stringify({ items }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
      state.subs = subsFromStored(body.items);
      state.dirty = false;
      renderSubs();
      const n = body.items.length;
      subsStatus(
        n
          ? `Saved ${n} ${n === 1 ? "subscription" : "subscriptions"}. The dashboard and Projects page now include them.`
          : "Saved. No subscriptions are counted.",
      );
    } catch (err) {
      subsStatus(`Not saved: ${err.message}`, true);
    } finally {
      btn.disabled = false;
    }
  }

  function onSubInput(e) {
    const el = e.target;
    if (!el.dataset || el.dataset.sub === undefined) return;
    const i = Number(el.dataset.sub);
    state.subs[i][el.dataset.field] = el.value;
    state.dirty = true;
    const cost = document.getElementById(`sc-${i}`);
    if (cost) cost.textContent = subCost(state.subs[i]);
  }

  // ---------- history in this browser ----------

  function renderHistory() {
    const h = window.ccmHistory.info();
    const btn = $("#history-toggle");
    btn.setAttribute("aria-checked", String(h.enabled));
    btn.querySelector(".switch-label").textContent = h.enabled ? "On" : "Off";
    const size = h.bytes < 1024 ? `${h.bytes} bytes` : `${Math.round(h.bytes / 1024)} KB`;
    $("#history-info").textContent = !h.enabled
      ? "Off. Nothing is stored in this browser."
      : h.providers.length
        ? `${size} stored for ${h.providers.join(", ")}, from ${h.since}.`
        : "On. Nothing stored yet; the dashboard saves data each time it loads.";
    $("#history-export").disabled = !h.providers.length;
    $("#history-clear").disabled = !h.providers.length;
  }

  function applyThemeLabel() {
    const t = localStorage.getItem("ccm-theme") || "system";
    const label = { system: "System", light: "Light", dark: "Dark" }[t];
    $("#theme").textContent = label;
    $("#theme").setAttribute("aria-label", `Colour theme: ${label}. Change theme`);
  }

  function init() {
    document.addEventListener("click", (e) => {
      const t = e.target.closest("[data-toggle]");
      if (t) toggle(t.dataset.toggle, t);
      const d = e.target.closest("[data-disconnect]");
      if (d) disconnect(d.dataset.disconnect, d.dataset.name, d);
      const addRule = e.target.closest("#add-rule");
      if (addRule) {
        const source = ["Shared", "Unassigned"].find((n) => state.projects.includes(n)) || "";
        state.rules.push(fromStored([{ source, provider: "*", method: "proportional" }])[0]);
        renderRules();
        document.getElementById(`src-${state.rules.length - 1}`).focus();
      }
      const rr = e.target.closest("[data-remove-rule]");
      if (rr) {
        state.rules.splice(Number(rr.dataset.removeRule), 1);
        renderRules();
        $("#add-rule").focus();
      }
      const at = e.target.closest("[data-add-target]");
      if (at) {
        const i = Number(at.dataset.addTarget);
        state.rules[i].targets.push({ project: "", pct: "" });
        renderRules();
        document.getElementById(`t-${i}-${state.rules[i].targets.length - 1}`).focus();
      }
      const rt = e.target.closest("[data-remove-target]");
      if (rt) {
        const [i, j] = rt.dataset.removeTarget.split(":").map(Number);
        state.rules[i].targets.splice(j, 1);
        renderRules();
      }
      if (e.target.closest("#add-sub")) {
        state.subs.push({ name: "", project: "", amount: "", period: "month", since: todayIso(), until: "" });
        renderSubs();
        document.getElementById(`sn-${state.subs.length - 1}`).focus();
      }
      const rs = e.target.closest("[data-remove-sub]");
      if (rs) {
        state.subs.splice(Number(rs.dataset.removeSub), 1);
        state.dirty = true;
        renderSubs();
        $("#add-sub").focus();
      }
      const f = e.target.closest("[data-filter]");
      if (f) {
        state.filter = f.dataset.filter;
        document.querySelectorAll("[data-filter]").forEach((b) => b.setAttribute("aria-pressed", String(b === f)));
        render();
      }
    });
    document.addEventListener(
      "toggle",
      (e) => {
        const d = e.target;
        if (!d.dataset || !d.dataset.details) return;
        if (d.open) state.open.add(d.dataset.details);
        else state.open.delete(d.dataset.details);
      },
      true,
    );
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
    $("#history-toggle").addEventListener("click", () => {
      const on = !window.ccmHistory.enabled();
      if (!on && !confirm("Turn off history and delete the history stored in this browser?")) return;
      window.ccmHistory.setEnabled(on);
      renderHistory();
    });
    $("#history-export").addEventListener("click", () => window.ccmHistory.download());
    $("#history-clear").addEventListener("click", () => {
      if (
        !confirm(
          "Delete the cost history stored in this browser? Data the providers still return comes back on the next visit.",
        )
      )
        return;
      window.ccmHistory.clear();
      renderHistory();
    });
    renderHistory();
    $("#shared-form").addEventListener("input", onRuleInput);
    $("#shared-form").addEventListener("change", onRuleInput);
    $("#shared-form").addEventListener("submit", saveRules);
    $("#subs-form").addEventListener("input", onSubInput);
    $("#subs-form").addEventListener("change", onSubInput);
    $("#subs-form").addEventListener("submit", saveSubs);
    window.addEventListener("beforeunload", (e) => {
      if (state.dirty) e.preventDefault();
    });
    applyThemeLabel();
    load().then(loadShared);
    loadSubs();
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
