// Guide page: connection steps and the cost of reading billing data, per provider.
"use strict";

(function () {
  const $ = (sel) => document.querySelector(sel);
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

  function badge(p) {
    if (!p.configured) return '<span class="badge">Not connected</span>';
    if (p.status === "ok") return '<span class="badge badge-ok">Live</span>';
    if (p.status === "error") return '<span class="badge badge-error">Refresh failed</span>';
    return '<span class="badge badge-pending">Waiting for data</span>';
  }

  /** Steps to sign in with the provider's account instead of a key. */
  function signinGuide(p) {
    const o = p.oauth;
    if (!o || !o.steps) return "";
    const chips = o.secrets
      .map(
        (s) =>
          `<li class="secret ${s.set ? "is-set" : ""}"><code>${esc(s.name)}</code><span>${s.set ? "Set" : "Missing"}</span></li>`,
      )
      .join("");
    const state = o.connected
      ? `Signed in${o.label ? ` as ${esc(o.label)}` : ""}.`
      : o.available
        ? 'Ready: press <a href="/settings#providers">Sign in</a> in Settings.'
        : "Not set up.";
    return `<details class="signin-guide">
        <summary>Sign in with ${esc(o.name)} instead of a key</summary>
        <p class="muted">${state}</p>
        <ol class="steps">${o.steps.map((s) => `<li>${esc(s)}</li>`).join("")}</ol>
        <p class="muted">Callback (redirect) URL to register:</p>
        <pre>${esc(o.redirectUri)}</pre>
        <ul class="secrets" aria-label="Sign-in secrets for ${esc(p.name)}">${chips}</ul>
      </details>`;
  }

  function article(p) {
    const g = p.guide || { steps: [], checkCost: "", delay: "" };
    const chips = p.secrets
      .map(
        (s) =>
          `<li class="secret ${s.set ? "is-set" : ""}"><code>${esc(s.name)}</code><span>${
            s.set ? "Set" : s.required ? "Missing" : "Optional"
          }</span></li>`,
      )
      .join("");
    return `<article class="guide-prov" id="p-${esc(p.id)}" aria-labelledby="h-${esc(p.id)}">
      <div class="prov-title"><h4 id="h-${esc(p.id)}">${esc(p.name)}</h4>${badge(p)}${
        p.enabled ? "" : '<span class="badge">Switched off</span>'
      }</div>
      <dl class="guide-facts">
        <div><dt>Cost to check</dt><dd>${esc(g.checkCost)}</dd></div>
        <div><dt>Data delay</dt><dd>${esc(g.delay)}</dd></div>
      </dl>
      <ol class="steps">${g.steps.map((s) => `<li>${esc(s)}</li>`).join("")}</ol>
      <ul class="secrets" aria-label="Secrets for ${esc(p.name)}">${chips}</ul>
      ${signinGuide(p)}
      <details>
        <summary>What the numbers include</summary>
        <ul class="notes">${p.notes.map((n) => `<li>${esc(n)}</li>`).join("")}</ul>
      </details>
      <p class="guide-links"><a href="${esc(p.docs)}" target="_blank" rel="noopener noreferrer">${esc(p.name)} API documentation</a></p>
    </article>`;
  }

  function render(data) {
    const all = data.providers;
    const connected = all.filter((p) => p.configured).length;
    $("#status").textContent = `${connected} of ${all.length} providers connected.`;
    $("#guide-providers").innerHTML = CATEGORIES.map(([key, label]) => {
      const items = all.filter((p) => p.category === key);
      if (!items.length) return "";
      return `<section class="prov-group" aria-labelledby="g-${key}">
        <h3 id="g-${key}">${label}</h3>
        <div class="guide-list">${items.map(article).join("")}</div>
      </section>`;
    }).join("");

    const url = `${location.origin}/mcp`;
    $("#mcp-url").textContent = url;
    $("#mcp-cmd").textContent =
      `claude mcp add --transport http cost-manager ${url} \\\n  --header "Authorization: Bearer YOUR_MCP_TOKEN"`;
    $("#mcp-state").innerHTML = data.mcpEnabled
      ? '<span class="badge badge-ok">On</span> MCP_TOKEN is set. Assistants with the token can read costs.'
      : '<span class="badge">Off</span> MCP_TOKEN is not set, so the MCP server answers 404.';
    $("#logout").hidden = data.authMode !== "password";

    // Jump to the provider named in the address (#p-aws) once its section exists.
    if (location.hash.startsWith("#p-")) {
      const el = document.getElementById(location.hash.slice(1));
      if (el) el.scrollIntoView();
    }
  }

  async function load() {
    try {
      const res = await fetch("/api/settings", { credentials: "same-origin" });
      if (res.status === 401) {
        location.href = "/login";
        return;
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      render(await res.json());
    } catch (err) {
      $("#status").textContent = `Could not load providers (${err.message}).`;
      $("#status").classList.add("is-error");
    }
  }

  function applyThemeLabel() {
    const t = localStorage.getItem("ccm-theme") || "system";
    const label = { system: "System", light: "Light", dark: "Dark" }[t];
    $("#theme").textContent = label;
    $("#theme").setAttribute("aria-label", `Colour theme: ${label}. Change theme`);
  }

  function init() {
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
