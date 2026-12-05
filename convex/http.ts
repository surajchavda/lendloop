import { httpRouter } from "convex/server";
import { internal } from "./_generated/api";
import { type ActionCtx, httpAction } from "./_generated/server";
import { isIsoDate } from "./lib/dates";
import { MAX_SKEW_SECONDS, verifyInbound } from "./lib/hmac";

// n8n -> Convex. Three endpoints, all behind the same check:
//   1. HMAC signature over timestamp, nonce, method, path and raw body
//   2. timestamp within five minutes
//   3. nonce never seen before (replay protection)
// A caller that fails any step gets the same bare 401; the reason is logged
// server-side only.
//
// Least privilege: each n8n workflow has its own secret, and a secret opens
// only the endpoints that workflow needs. The error handler's secret can file
// an error report and nothing else; it cannot read loans or write reminders.

const MAX_BODY_BYTES = 16 * 1024;

/** Scope -> name of the Convex environment variable holding its secret. */
const SCOPE_SECRETS = {
  reminders: "AUTOMATION_SECRET", // overdue-reminders workflow
  errors: "ERROR_REPORT_SECRET", // error-handler workflow
} as const;
type Scope = keyof typeof SCOPE_SECRETS;

const http = httpRouter();

http.route({
  path: "/automation/overdue-loans",
  method: "GET",
  handler: httpAction(async (ctx, request) => {
    const denied = await authenticate(ctx, request, "", "reminders");
    if (denied) return denied;
    return json(200, await ctx.runQuery(internal.automation.overdueLoans, {}));
  }),
});

http.route({
  path: "/automation/reminders",
  method: "POST",
  handler: httpAction(async (ctx, request) => {
    const body = await readBody(request);
    if (body === null) return json(413, { error: "payload_too_large" });
    const denied = await authenticate(ctx, request, body, "reminders");
    if (denied) return denied;

    const input = parseObject(body);
    if (
      !input ||
      typeof input.loanId !== "string" ||
      typeof input.reminderDate !== "string" ||
      !isIsoDate(input.reminderDate) ||
      (input.status !== "sent" && input.status !== "failed")
    ) {
      return json(400, { error: "invalid_body" });
    }
    const outcome = await ctx.runMutation(internal.automation.recordReminder, {
      loanId: input.loanId,
      reminderDate: input.reminderDate,
      status: input.status,
    });
    const status = outcome.result === "unknown_loan" ? 404 : outcome.result === "date_out_of_range" ? 400 : 200;
    return json(status, status === 400 ? { error: "invalid_body" } : outcome);
  }),
});

http.route({
  path: "/automation/errors",
  method: "POST",
  handler: httpAction(async (ctx, request) => {
    const body = await readBody(request);
    if (body === null) return json(413, { error: "payload_too_large" });
    const denied = await authenticate(ctx, request, body, "errors");
    if (denied) return denied;

    const input = parseObject(body);
    if (
      !input ||
      typeof input.executionId !== "string" ||
      typeof input.workflowName !== "string" ||
      typeof input.message !== "string"
    ) {
      return json(400, { error: "invalid_body" });
    }
    const outcome = await ctx.runMutation(internal.automation.recordError, {
      executionId: input.executionId.slice(0, 100),
      workflowName: input.workflowName.slice(0, 100),
      nodeName: typeof input.nodeName === "string" ? input.nodeName.slice(0, 100) : undefined,
      message: input.message.slice(0, 500),
    });
    return json(200, outcome);
  }),
});

export default http;

/** Returns a 4xx/5xx Response when the request must be refused, else null. */
async function authenticate(
  ctx: ActionCtx,
  request: Request,
  body: string,
  scope: Scope,
): Promise<Response | null> {
  const secret = process.env[SCOPE_SECRETS[scope]];
  if (!secret) {
    console.error(`${SCOPE_SECRETS[scope]} is not set; refusing automation request.`);
    return json(503, { error: "not_configured" });
  }
  const verified = await verifyInbound({
    secret,
    method: request.method,
    path: new URL(request.url).pathname,
    body,
    headers: request.headers,
  });
  if (!verified.ok) {
    console.warn(`Rejected automation request: ${verified.reason}`);
    return json(401, { error: "unauthorized" });
  }
  const fresh = await ctx.runMutation(internal.automation.consumeNonce, {
    nonce: verified.nonce,
    // Keep the nonce for as long as its timestamp could still be accepted.
    expiresAt: (verified.timestamp + 2 * MAX_SKEW_SECONDS) * 1000,
  });
  if (!fresh) {
    console.warn("Rejected automation request: replayed nonce");
    return json(401, { error: "unauthorized" });
  }
  return null;
}

async function readBody(request: Request): Promise<string | null> {
  const body = await request.text();
  return new TextEncoder().encode(body).length > MAX_BODY_BYTES ? null : body;
}

function parseObject(body: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(body);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function json(status: number, data: unknown): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });
}
