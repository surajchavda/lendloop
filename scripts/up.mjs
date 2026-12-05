// One command to set up and run LendLoop locally.
//
//   npm run up                 set up everything, then run the app
//   npm run up -- --demo       also load the demo data
//   npm run up -- --no-start   set up and check, without running the app
//
// You supply the two Clerk keys in .env.local. Everything else is done here and
// is safe to repeat: the integration secrets are generated afresh on each run.
// Values are never printed.

import { spawn, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
process.chdir(root);

const args = new Set(process.argv.slice(2));
const unknown = [...args].filter((a) => !["--demo", "--no-start"].includes(a));

function fail(message) {
  console.error(`\n✖ ${message}`);
  process.exit(1);
}
const step = (title) => console.log(`\n▸ ${title}`);

function run(command, commandArgs, { env, quiet } = {}) {
  const result = spawnSync(command, commandArgs, {
    stdio: quiet ? "pipe" : "inherit",
    env: { ...process.env, ...env },
    encoding: "utf8",
  });
  if (result.status !== 0) {
    if (quiet) process.stderr.write(`${result.stdout ?? ""}${result.stderr ?? ""}`);
    fail(`"${command} ${commandArgs.slice(0, 3).join(" ")}" failed. Fix the error above and run npm run up again.`);
  }
}

if (unknown.length) fail(`Unknown option: ${unknown.join(" ")}`);

step("Checking prerequisites");
if (Number(process.versions.node.split(".")[0]) < 20) fail("Node 20 or newer is needed.");
if (spawnSync("docker", ["info"], { stdio: "ignore" }).status !== 0) fail("Docker is not running. Start it and try again.");

if (!existsSync(".env.local")) {
  copyFileSync(".env.example", ".env.local");
  fail("Created .env.local. Put your two Clerk keys in it (see README, Quick start) and run npm run up again.");
}

if (!existsSync("node_modules")) {
  step("Installing dependencies");
  run("npm", ["install"]);
}

const { parseEnv, readSettings } = await import("./lib/setup-env.mjs");
const { portFree } = await import("./lib/ports.mjs");
const readEnv = () => parseEnv(readFileSync(".env.local", "utf8"));
const settings = readSettings(readEnv(), process.env);
if (settings.problems.length) fail(settings.problems.join("\n  "));
const { appPort, n8nPort, issuer } = settings;

if (!args.has("--no-start") && !(await portFree(appPort))) {
  fail(`Port ${appPort} is in use. Stop what is using it, or set APP_PORT in .env.local.`);
}
const n8nRunning = spawnSync("docker", ["compose", "ps", "-q", "--status", "running", "n8n"], { encoding: "utf8" }).stdout?.trim();
if (!n8nRunning && !(await portFree(n8nPort))) {
  fail(`Port ${n8nPort} is in use. Stop what is using it, or set N8N_PORT in .env.local.`);
}

// Non-interactive local Convex: no account and no prompts.
const convexEnv = settings.agentMode ? { CONVEX_AGENT_MODE: "anonymous" } : {};
const convex = (commandArgs, options) => run("npx", ["convex", ...commandArgs], { env: convexEnv, ...options });

step("Preparing the local Convex deployment");
if (settings.needsInit) convex(["init"]);
convex(["env", "set", "CLERK_JWT_ISSUER_DOMAIN", issuer], { quiet: true });
console.log(`Convex will accept sign-ins from ${issuer}`);

const siteUrl = readEnv().NEXT_PUBLIC_CONVEX_SITE_URL;
if (!siteUrl) fail("NEXT_PUBLIC_CONVEX_SITE_URL is missing from .env.local after Convex setup.");
const sitePort = new URL(siteUrl).port || "3211";
const webhookUrl = `http://localhost:${n8nPort}/webhook/lendloop/loan-events`;

step("Generating the integration secrets");
run("bash", ["scripts/setup-secrets.sh", `http://host.docker.internal:${sitePort}`, webhookUrl], { env: convexEnv });

step("Deploying the Convex functions");
convex(["dev", "--once"]);
if (args.has("--demo")) {
  step("Loading demo data");
  convex(["run", "seed:demo"]);
}

step("Starting n8n and importing the workflows");
const n8nEnv = { N8N_PORT: String(n8nPort) };
run("docker", ["compose", "up", "-d", "--force-recreate"], { env: n8nEnv });
run("bash", ["scripts/import-workflows.sh"], { env: n8nEnv });

step("Checking the webhook's security");
run("node", ["scripts/smoke-n8n.mjs", webhookUrl]);

if (args.has("--no-start")) {
  console.log("\n✔ Set up and checked. Run npm run up to start the app. n8n is still running: npm run down stops it.");
  process.exit(0);
}

step("Starting Convex and the app (Ctrl+C stops everything)");
console.log(`App: http://localhost:${appPort}    n8n: http://localhost:${n8nPort}`);
console.log(`To make yourself an admin, sign in once, then in another terminal: npm run admin -- user_xxx`);
const app = spawn("npx", ["convex", "dev", "--start", `npx next dev -p ${appPort}`], {
  stdio: "inherit",
  env: { ...process.env, ...convexEnv },
});
// Ctrl+C reaches the child too. Wait for it, then stop n8n.
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => app.kill(signal));
app.on("exit", (code) => {
  step("Stopping n8n");
  spawnSync("docker", ["compose", "stop"], { stdio: "inherit", env: { ...process.env, ...n8nEnv } });
  process.exit(code ?? 0);
});
