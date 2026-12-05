import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "../convex/_generated/api";
import { hmacSha256Hex } from "../convex/lib/hmac";
import { MAX_ATTEMPTS, STUCK_AFTER_MS } from "../convex/notifications";
import { WEBHOOK_SECRET, WEBHOOK_URL, drainScheduled, isoDay, setup, signIn, toolInput } from "./helpers";

// Convex -> n8n: what is sent, how it is signed, and what happens on failure.

type Call = { url: string; headers: Record<string, string>; body: string };
let calls: Call[];

function mockN8n(respond: () => Response | Promise<Response>) {
  calls = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit) => {
      calls.push({ url, headers: init.headers as Record<string, string>, body: String(init.body) });
      return respond();
    }),
  );
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubEnv("N8N_WEBHOOK_URL", WEBHOOK_URL);
  vi.stubEnv("N8N_WEBHOOK_SECRET", WEBHOOK_SECRET);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

async function requestMade() {
  const t = setup();
  const alice = await signIn(t, "Alice");
  const bob = await signIn(t, "Bob");
  const admin = await signIn(t, "Dana");
  await t.mutation(internal.users.setRole, { clerkUserId: admin.subject, role: "admin" });
  const toolId = await alice.as.mutation(api.tools.create, toolInput);
  const loanId = await bob.as.mutation(api.loans.request, { toolId, startDate: isoDay(1), endDate: isoDay(2) });
  return { t, alice, bob, admin, toolId, loanId };
}

describe("loan event webhook", () => {
  test("shows an admin which deliveries are retrying, and when the next try is", async () => {
    mockN8n(() => new Response("{}", { status: 500 }));
    const { t, admin } = await requestMade();
    // One attempt, run directly; the fake clock never fires the scheduled ones.
    const [delivery] = await t.run((ctx) => ctx.db.query("outbox").collect());
    await t.action(internal.notifications.deliver, { outboxId: delivery._id });

    const health = await admin.as.query(api.admin.automationHealth, {});
    expect(health.failedDeliveries).toEqual([]);
    expect(health.retryingDeliveries).toMatchObject([
      { event: "request.created", attempts: 1, maxAttempts: MAX_ATTEMPTS, lastError: expect.stringContaining("500") },
    ]);
    expect(health.retryingDeliveries[0].nextAttemptAt).toBeGreaterThan(Date.now());
  });

  test("is sent when a request is created and on every status change", async () => {
    mockN8n(() => new Response("{}", { status: 200 }));
    const { t, alice, bob, loanId } = await requestMade();
    await drainScheduled(t);
    await alice.as.mutation(api.loans.decide, { loanId, decision: "approved" });
    await drainScheduled(t);
    await alice.as.mutation(api.loans.markReturned, { loanId });
    await drainScheduled(t);

    const sent = calls.map((c) => JSON.parse(c.body));
    expect(sent.map((p) => p.event)).toEqual(["request.created", "request.approved", "loan.returned"]);
    // The lender hears about the request; the borrower hears about the outcome.
    expect(sent.map((p) => p.recipient.id)).toEqual([alice.userId, bob.userId, bob.userId]);
    expect(calls.every((c) => c.url === WEBHOOK_URL)).toBe(true);
  });

  test("carries only the fields the notification needs", async () => {
    mockN8n(() => new Response("{}", { status: 200 }));
    const { t, alice, loanId } = await requestMade();
    await drainScheduled(t);

    const payload = JSON.parse(calls[0].body);
    expect(payload).toEqual({
      eventId: expect.any(String),
      event: "request.created",
      loan: { id: loanId, toolName: "Cordless drill", startDate: isoDay(1), endDate: isoDay(2) },
      recipient: { id: alice.userId, firstName: "Alice" },
    });
    // No surname, token, Clerk id, description or the other party.
    expect(calls[0].body).not.toMatch(/Example|clerk|user_|18V|Bob/);
  });

  test("is signed with HMAC-SHA256 over timestamp and raw body", async () => {
    mockN8n(() => new Response("{}", { status: 200 }));
    const { t } = await requestMade();
    await drainScheduled(t);

    const { headers, body } = calls[0];
    const timestamp = headers["x-lendloop-timestamp"];
    expect(Number(timestamp)).toBe(Math.floor(Date.now() / 1000));
    expect(headers["x-lendloop-signature"]).toBe(
      "sha256=" + (await hmacSha256Hex(WEBHOOK_SECRET, `${timestamp}.${body}`)),
    );
    expect(headers["x-lendloop-event-id"]).toBe(JSON.parse(body).eventId);
    expect(JSON.stringify(headers)).not.toContain(WEBHOOK_SECRET);
  });

  test("records the delivery as activity on the loan", async () => {
    mockN8n(() => new Response("{}", { status: 200 }));
    const { t, bob } = await requestMade();
    await drainScheduled(t);
    const [loan] = await bob.as.query(api.loans.mine, {});
    expect(loan.activity).toEqual([
      { kind: "notification", event: "request.created", status: "sent", occurredAt: expect.any(Number) },
    ]);
  });

  test("is retried with the same event id and a fresh signature, then succeeds", async () => {
    let attempt = 0;
    mockN8n(() => (++attempt < 3 ? new Response("down", { status: 503 }) : new Response("{}", { status: 200 })));
    const { t, admin } = await requestMade();
    await drainScheduled(t);

    expect(calls).toHaveLength(3);
    expect(new Set(calls.map((c) => c.headers["x-lendloop-event-id"])).size).toBe(1);
    expect(new Set(calls.map((c) => c.headers["x-lendloop-timestamp"])).size).toBe(3);
    const health = await admin.as.query(api.admin.automationHealth, {});
    expect(health).toMatchObject({ pendingDeliveries: 0, failedDeliveries: [] });
  });

  test("gives up after the maximum attempts and is then visible to admins", async () => {
    mockN8n(() => {
      throw new Error("connect ECONNREFUSED");
    });
    const { t, admin, bob } = await requestMade();
    await drainScheduled(t);

    expect(calls).toHaveLength(MAX_ATTEMPTS);
    const health = await admin.as.query(api.admin.automationHealth, {});
    expect(health.failedDeliveries).toHaveLength(1);
    expect(health.failedDeliveries[0]).toMatchObject({
      event: "request.created",
      attempts: MAX_ATTEMPTS,
      lastError: "connect ECONNREFUSED",
    });
    expect((await bob.as.query(api.loans.mine, {}))[0].activity[0]).toMatchObject({ status: "failed" });

    // An admin can re-queue it once n8n is back; the same event is delivered once.
    mockN8n(() => new Response("{}", { status: 200 }));
    await admin.as.mutation(api.admin.retryDelivery, { outboxId: health.failedDeliveries[0]._id });
    await drainScheduled(t);
    expect(calls).toHaveLength(1);
    expect((await admin.as.query(api.admin.automationHealth, {})).failedDeliveries).toHaveLength(0);
    const activity = (await bob.as.query(api.loans.mine, {}))[0].activity;
    expect(activity).toHaveLength(1);
    expect(activity[0].status).toBe("sent");
  });

  test("does not retry when n8n rejects the request (4xx)", async () => {
    mockN8n(() => new Response("{}", { status: 401 }));
    const { t, admin } = await requestMade();
    await drainScheduled(t);
    expect(calls).toHaveLength(1);
    const health = await admin.as.query(api.admin.automationHealth, {});
    expect(health.failedDeliveries[0].lastError).toBe("n8n responded with HTTP 401");
  });

  test("fails visibly, without calling out, when the webhook is not configured", async () => {
    mockN8n(() => new Response("{}", { status: 200 }));
    vi.stubEnv("N8N_WEBHOOK_SECRET", "");
    const { t, admin } = await requestMade();
    await drainScheduled(t);
    expect(calls).toHaveLength(0);
    const health = await admin.as.query(api.admin.automationHealth, {});
    expect(health.failedDeliveries[0].lastError).toMatch(/not set/);
  });

  test("a delivery whose attempt died without a result is picked up again by the sweeper", async () => {
    mockN8n(() => new Response("{}", { status: 200 }));
    const { t, admin, bob, loanId } = await requestMade();
    await drainScheduled(t);
    // A pending row with nothing scheduled: what is left when a delivery action
    // is killed before it can record its result.
    const stuck = (attempts: number, nextAttemptAt: number) =>
      t.run((ctx) =>
        ctx.db.insert("outbox", {
          eventId: `stuck-${attempts}-${nextAttemptAt}`,
          loanId,
          event: "request.approved",
          recipientId: bob.userId,
          status: "pending",
          attempts,
          nextAttemptAt,
        }),
      );
    const now = Date.now();
    await stuck(0, now - STUCK_AFTER_MS - 1000); // stuck: re-queued
    await stuck(MAX_ATTEMPTS - 1, now - STUCK_AFTER_MS - 2000); // stuck on its last attempt: failed
    await stuck(1, now + 60_000); // waiting for a normal retry: left alone
    expect((await admin.as.query(api.admin.automationHealth, {})).stuckDeliveries).toBe(2);

    calls = [];
    expect(await t.mutation(internal.notifications.requeueStuck, {})).toEqual({ requeued: 1, failed: 1 });
    await drainScheduled(t);
    // One call: the re-queued row. The row waiting for its retry was not touched.
    expect(calls.map((c) => c.headers["x-lendloop-event-id"])).toEqual([`stuck-0-${now - STUCK_AFTER_MS - 1000}`]);

    const health = await admin.as.query(api.admin.automationHealth, {});
    expect(health).toMatchObject({ stuckDeliveries: 0, pendingDeliveries: 1 });
    expect(health.failedDeliveries).toHaveLength(1);
    expect(health.failedDeliveries[0]).toMatchObject({ attempts: MAX_ATTEMPTS });
    expect(health.failedDeliveries[0].lastError).toMatch(/without reporting a result/);
    // Running the sweeper again changes nothing.
    expect(await t.mutation(internal.notifications.requeueStuck, {})).toEqual({ requeued: 0, failed: 0 });
  });

  test("a failing webhook never blocks or rolls back the user's action", async () => {
    mockN8n(() => {
      throw new Error("n8n is down");
    });
    const { t, bob } = await requestMade();
    expect((await bob.as.query(api.loans.mine, {}))[0].status).toBe("pending");
    await drainScheduled(t);
    expect((await bob.as.query(api.loans.mine, {}))[0].status).toBe("pending");
  });
});
