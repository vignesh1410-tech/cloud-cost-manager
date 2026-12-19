function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

function shell(title: string, body: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>${esc(title)}</title>
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<script src="/theme.js"></script>
<link rel="stylesheet" href="/styles.css">
</head>
<body class="gate">
<main class="gate-card">
<p class="brand"><span class="brand-mark" aria-hidden="true"></span>Cloud Cost Manager</p>
${body}
</main>
</body>
</html>`;
}

export function loginPage(error?: string): string {
  return shell(
    "Sign in · Cloud Cost Manager",
    `<h1>Sign in</h1>
<form method="post" action="/login" class="gate-form">
  <label for="password">Password</label>
  <input id="password" name="password" type="password" autocomplete="current-password" required autofocus${error ? ' aria-describedby="login-error" aria-invalid="true"' : ""}>
  ${error ? `<p id="login-error" class="field-error" role="alert">${esc(error)}</p>` : ""}
  <button type="submit" class="btn btn-primary">Sign in</button>
</form>`,
  );
}

export function setupPage(): string {
  return shell(
    "Setup needed · Cloud Cost Manager",
    `<h1>Sign-in is not set up</h1>
<p class="muted">This dashboard shows private spending, so it stays closed until a sign-in method is set. Set either the two Cloudflare Access secrets (<code>ACCESS_TEAM_DOMAIN</code>, <code>ACCESS_AUD</code>) or <code>DASHBOARD_PASSWORD</code> and <code>SESSION_SECRET</code>. The README has the commands.</p>`,
  );
}
