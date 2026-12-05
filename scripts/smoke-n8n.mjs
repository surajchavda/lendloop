// Live check of the Convex -> n8n webhook's security, against a running n8n.
//
//   npm run n8n:smoke
//
// Reads LENDLOOP_WEBHOOK_SECRET from n8n/.env (never prints it), then sends:
//   1. a correctly signed event     -> expects 200
//   2. the same event again (replay) -> expects 200 with duplicate: true
//   3. a tampered body               -> expects 401
//   4. a stale timestamp             -> expects 401
//   5. no signature                  -> expects 401

import { createHmac, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

const env = Object.fromEntries(
  readFileSync(new URL("../n8n/.env", import.meta.url), "utf8")
    .split("\n")
    .filter((line) => line.includes("=") && !line.startsWith("#"))
    .map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1).trim()]),
);
const secret = env.LENDLOOP_WEBHOOK_SECRET;
if (!secret) throw new Error("LENDLOOP_WEBHOOK_SECRET is missing from n8n/.env");

const url = process.argv[2] ?? "http://localhost:5678/webhook/lendloop/loan-events";
const sign = (timestamp, body) =>
  "sha256=" + createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex");

const body = JSON.stringify({
  eventId: randomUUID(),
  event: "request.approved",
  loan: { id: "smoke-test", toolName: "Smoke-test drill", startDate: "2030-01-01", endDate: "2030-01-02" },
  recipient: { id: "smoke-test-user", firstName: "Tester" },
});
const now = Math.floor(Date.now() / 1000);

async function send(label, expected, { timestamp = now, sentBody = body, signature = sign(timestamp, body) } = {}) {
  const headers = { "content-type": "application/json", "x-lendloop-timestamp": String(timestamp) };
  if (signature) headers["x-lendloop-signature"] = signature;
  const response = await fetch(url, { method: "POST", headers, body: sentBody });
  const text = await response.text();
  const ok = response.status === expected.status && (!expected.contains || text.includes(expected.contains));
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}: HTTP ${response.status} ${text.slice(0, 80)}`);
  return ok;
}

const results = [
  await send("valid signature", { status: 200, contains: '"ok":true' }),
  await send("replay of the same event", { status: 200, contains: '"duplicate":true' }),
  await send("tampered body", { status: 401 }, { sentBody: body.replace("approved", "declined") }),
  await send("stale timestamp", { status: 401 }, { timestamp: now - 3600, signature: sign(now - 3600, body) }),
  await send("missing signature", { status: 401 }, { signature: null }),
];
process.exit(results.every(Boolean) ? 0 : 1);
