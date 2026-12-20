// Settings page: switch providers on or off and see which secrets each one needs.
"use strict";

(function () {
  const $ = (sel) => document.querySelector(sel);
  const state = { data: null, filter: "all", open: new Set() };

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
      <ul class="secrets" aria-label="Secrets">${chips}</ul>
      <details${open} data-details="${esc(p.id)}">
        <summary>${p.configured ? "Details" : "How to connect"}</summary>
        <div class="prov-setup">
          <p>${esc(p.hint)}</p>
          <pre>${esc(cmds)}</pre>
          <p class="muted">Run in the project folder. ${meta.join(". ")}.</p>
          <ul class="notes">${p.notes.map((n) => `<li>${esc(n)}</li>`).join("")}</ul>
          <p><a href="${esc(p.docs)}" target="_blank" rel="noopener noreferrer">Provider documentation</a></p>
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
    applyThemeLabel();
    load();
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
