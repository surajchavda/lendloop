// Pure helpers for scripts/up.mjs: reading .env.local and validating it.
// Nothing here prints a value.

/** Parses KEY=value lines. Understands quotes and trailing "# comments". */
export function parseEnv(text) {
  const env = {};
  for (const line of text.split(/\r?\n/)) {
    const match = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (!match) continue;
    const raw = match[2];
    const quoted = raw.match(/^(["'])(.*?)\1/);
    env[match[1]] = quoted ? quoted[2] : raw.replace(/(^|\s)#.*$/, "").trim();
  }
  return env;
}

/**
 * A Clerk publishable key is pk_test_ or pk_live_ followed by the base64 of the
 * Frontend API host and a "$". That host is the issuer Convex verifies against.
 */
export function issuerFromPublishableKey(key) {
  const match = /^pk_(?:test|live)_([A-Za-z0-9+/=_-]+)$/.exec(key ?? "");
  if (!match) return null;
  const decoded = Buffer.from(match[1], "base64").toString("utf8");
  const host = /^([a-z0-9-]+(?:\.[a-z0-9-]+)+)\$$/i.exec(decoded);
  return host ? `https://${host[1]}` : null;
}

function port(value, fallback, name, problems) {
  if (!value) return fallback;
  const number = Number(value);
  if (Number.isInteger(number) && number > 0 && number < 65536) return number;
  problems.push(`${name} must be a port number.`);
  return fallback;
}

/** Checks what the person has to supply. Messages name variables, never values. */
export function readSettings(env, overrides = {}) {
  const problems = [];
  const publishableKey = env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY;
  const derived = issuerFromPublishableKey(publishableKey);
  if (!publishableKey) problems.push("NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY is empty in .env.local.");
  else if (!derived) problems.push("NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY is not a Clerk publishable key (pk_test_...).");
  if (!env.CLERK_SECRET_KEY) problems.push("CLERK_SECRET_KEY is empty in .env.local.");
  else if (!/^sk_(test|live)_/.test(env.CLERK_SECRET_KEY)) problems.push("CLERK_SECRET_KEY is not a Clerk secret key (sk_test_...).");

  const issuer = (env.CLERK_JWT_ISSUER_DOMAIN || derived || "").replace(/\/+$/, "");
  if (issuer && !/^https:\/\/[^\s/]+$/.test(issuer)) problems.push("CLERK_JWT_ISSUER_DOMAIN must look like https://your-app.clerk.accounts.dev.");

  const deployment = env.CONVEX_DEPLOYMENT ?? "";
  if (deployment && !/^(anonymous|local):/.test(deployment)) {
    problems.push("CONVEX_DEPLOYMENT points at a cloud deployment. This script sets up a local one; for cloud, follow docs/setup.md.");
  }

  return {
    problems,
    issuer,
    needsInit: !deployment,
    // Agent mode is the Convex CLI's no-prompt path, and its deployment is named
    // "anonymous-agent". A deployment created by hand keeps the normal CLI mode.
    agentMode: !deployment || /^anonymous:anonymous-agent$/.test(deployment),
    appPort: port(overrides.APP_PORT || env.APP_PORT, 3000, "APP_PORT", problems),
    n8nPort: port(overrides.N8N_PORT || env.N8N_PORT, 5678, "N8N_PORT", problems),
  };
}
