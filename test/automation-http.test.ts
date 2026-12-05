import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api } from "../convex/_generated/api";
import {
  AUTOMATION_SECRET,
  ERROR_REPORT_SECRET,
  drainScheduled,
  freshNonce,
  isoDay,
  setup,
  signIn,
  signedInit,
  toolInput,
  type TestConvex,
} from "./helpers";

// n8n -> Convex: signature, freshness, replay and idempotency of the endpoints.

const OVERDUE = "/automation/overdue-loans";
const REMINDERS = "/automation/reminders";
const ERRORS = "/automation/errors";

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubEnv("AUTOMATION_SECRET", AUTOMATION_SECRET);
  vi.stubEnv("ERROR_REPORT_SECRET", ERROR_REPORT_SECRET);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

/** Alice lends Bob a drill for today and tomorrow; then `days` days pass. */
async function overdueLoan(days = 4) {
  const t = setup();
  const alice = await signIn(t, "Alice");
  const bob = await signIn(t, "Bob");
  const toolId = await alice.as.mutation(api.tools.create, toolInput);
  const loanId = await bob.as.mutation(api.loans.request, {
    toolId,
    startDate: isoDay(0),
    endDate: isoDay(1),
  });
  await alice.as.mutation(api.loans.decide, { loanId, decision: "approved" });
  await drainScheduled(t);
  vi.setSystemTime(Date.now() + days * 86_400_000);
  return { t, alice, bob, loanId };
}

async function reminderRows(t: TestConvex) {
  return await t.run(async (ctx) =>
    (await ctx.db.query("automationEvents").collect()).filter((e) => e.kind === "reminder"),
  );
}

describe("signature verification", () => {
  test("a correctly signed request is accepted", async () => {
    const { t } = await overdueLoan();
    const response = await t.fetch(OVERDUE, await signedInit("GET", OVERDUE));
    expect(response.status).toBe(200);
  });

  test("an unsigned request is rejected", async () => {
    const { t } = await overdueLoan();
    expect((await t.fetch(OVERDUE, { method: "GET" })).status).toBe(401);
    expect((await t.fetch(REMINDERS, { method: "POST", body: "{}" })).status).toBe(401);
    expect((await t.fetch(ERRORS, { method: "POST", body: "{}" })).status).toBe(401);
  });

  test("a signature made with the wrong secret is rejected", async () => {
    const { t } = await overdueLoan();
    const init = await signedInit("GET", OVERDUE, undefined, { secret: "not-the-secret" });
    const response = await t.fetch(OVERDUE, init);
    expect(response.status).toBe(401);
    // The response does not say why, so it cannot be used to probe the check.
    expect(await response.json()).toEqual({ error: "unauthorized" });
  });

  test("a body changed after signing is rejected", async () => {
    const { t, loanId } = await overdueLoan();
    const init = await signedInit("POST", REMINDERS, {
      loanId,
      reminderDate: isoDay(0),
      status: "failed",
    });
    const tampered = { ...init, body: String(init.body).replace("failed", "sent") };
    expect((await t.fetch(REMINDERS, tampered)).status).toBe(401);
    expect(await reminderRows(t)).toHaveLength(0);
  });

  test("a signature for one endpoint cannot be used on another", async () => {
    const { t } = await overdueLoan();
    const init = await signedInit("POST", ERRORS, { executionId: "1", workflowName: "w", message: "m" });
    expect((await t.fetch(REMINDERS, init)).status).toBe(401);
  });

  test("a request older than five minutes is rejected", async () => {
    const { t } = await overdueLoan();
    const stale = Math.floor(Date.now() / 1000) - 301;
    expect((await t.fetch(OVERDUE, await signedInit("GET", OVERDUE, undefined, { timestamp: stale }))).status).toBe(401);
    const future = Math.floor(Date.now() / 1000) + 301;
    expect((await t.fetch(OVERDUE, await signedInit("GET", OVERDUE, undefined, { timestamp: future }))).status).toBe(401);
  });

  test("a replayed request is rejected", async () => {
    const { t, loanId } = await overdueLoan();
    const init = await signedInit("POST", REMINDERS, { loanId, reminderDate: isoDay(0), status: "sent" });
    expect((await t.fetch(REMINDERS, init)).status).toBe(200);
    // Byte-for-byte the same request again: valid signature, used nonce.
    expect((await t.fetch(REMINDERS, init)).status).toBe(401);

    const get = await signedInit("GET", OVERDUE);
    expect((await t.fetch(OVERDUE, get)).status).toBe(200);
    expect((await t.fetch(OVERDUE, get)).status).toBe(401);
  });

  test("a malformed nonce or timestamp is rejected", async () => {
    const { t } = await overdueLoan();
    expect((await t.fetch(OVERDUE, await signedInit("GET", OVERDUE, undefined, { nonce: "short" }))).status).toBe(401);
    const init = await signedInit("GET", OVERDUE);
    const headers = { ...(init.headers as Record<string, string>), "x-lendloop-timestamp": "soon" };
    expect((await t.fetch(OVERDUE, { ...init, headers })).status).toBe(401);
  });

  test("fails closed when the secret is not configured", async () => {
    const { t } = await overdueLoan();
    vi.stubEnv("AUTOMATION_SECRET", "");
    expect((await t.fetch(OVERDUE, await signedInit("GET", OVERDUE))).status).toBe(503);
  });

  test("each secret opens only the endpoints of its own workflow", async () => {
    const { t, loanId } = await overdueLoan();
    const reminder = { loanId, reminderDate: isoDay(0), status: "sent" };
    const report = { executionId: "1", workflowName: "w", message: "m" };
    // The error handler's secret cannot read loans or write reminders.
    const asErrors = { secret: ERROR_REPORT_SECRET };
    expect((await t.fetch(OVERDUE, await signedInit("GET", OVERDUE, undefined, asErrors))).status).toBe(401);
    expect((await t.fetch(REMINDERS, await signedInit("POST", REMINDERS, reminder, asErrors))).status).toBe(401);
    // The reminder workflow's secret cannot file error reports.
    const asReminders = { secret: AUTOMATION_SECRET };
    expect((await t.fetch(ERRORS, await signedInit("POST", ERRORS, report, asReminders))).status).toBe(401);
    expect(await reminderRows(t)).toHaveLength(0);
    expect(await t.run((ctx) => ctx.db.query("automationErrors").collect())).toHaveLength(0);

    // Each endpoint fails closed on its own secret only.
    vi.stubEnv("ERROR_REPORT_SECRET", "");
    expect((await t.fetch(ERRORS, await signedInit("POST", ERRORS, report))).status).toBe(503);
    expect((await t.fetch(OVERDUE, await signedInit("GET", OVERDUE))).status).toBe(200);
  });

  test("expired nonces are purged by the cron job", async () => {
    const { t } = await overdueLoan();
    await t.fetch(OVERDUE, await signedInit("GET", OVERDUE));
    expect(await t.run((ctx) => ctx.db.query("nonces").collect())).toHaveLength(1);
    vi.setSystemTime(Date.now() + 11 * 60_000);
    const { internal } = await import("../convex/_generated/api");
    await t.mutation(internal.automation.purgeExpiredNonces, {});
    expect(await t.run((ctx) => ctx.db.query("nonces").collect())).toHaveLength(0);
  });
});

describe("overdue loans endpoint", () => {
  test("returns overdue loans with only the fields a reminder needs", async () => {
    const { t, loanId, bob } = await overdueLoan(4);
    const response = await t.fetch(OVERDUE, await signedInit("GET", OVERDUE));
    const data = await response.json();
    expect(data).toEqual({
      asOf: isoDay(0),
      loans: [
        {
          loanId,
          toolName: "Cordless drill",
          dueDate: isoDay(-3),
          daysOverdue: 3,
          borrower: { id: bob.userId, firstName: "Bob" },
        },
      ],
    });
  });

  test("does not list loans that are on time, returned or only requested", async () => {
    const { t, alice, loanId } = await overdueLoan(1); // due today, not overdue yet
    let data = await (await t.fetch(OVERDUE, await signedInit("GET", OVERDUE))).json();
    expect(data.loans).toEqual([]);

    vi.setSystemTime(Date.now() + 3 * 86_400_000);
    await alice.as.mutation(api.loans.markReturned, { loanId });
    await drainScheduled(t);
    data = await (await t.fetch(OVERDUE, await signedInit("GET", OVERDUE))).json();
    expect(data.loans).toEqual([]);
  });
});

describe("reminder write-back", () => {
  test("a retried reminder creates exactly one record", async () => {
    const { t, loanId } = await overdueLoan();
    const body = { loanId, reminderDate: isoDay(0), status: "sent" };

    const first = await t.fetch(REMINDERS, await signedInit("POST", REMINDERS, body));
    expect(await first.json()).toEqual({ result: "recorded" });

    // n8n retries after a lost response: same content, fresh signature.
    for (let i = 0; i < 3; i++) {
      const retry = await t.fetch(REMINDERS, await signedInit("POST", REMINDERS, body));
      expect(retry.status).toBe(200);
      expect(await retry.json()).toEqual({ result: "duplicate" });
    }
    expect(await reminderRows(t)).toHaveLength(1);
  });

  test("a loan reminded today is not offered for another reminder until tomorrow", async () => {
    const { t, loanId } = await overdueLoan();
    await t.fetch(REMINDERS, await signedInit("POST", REMINDERS, { loanId, reminderDate: isoDay(0), status: "sent" }));
    let data = await (await t.fetch(OVERDUE, await signedInit("GET", OVERDUE))).json();
    expect(data.loans).toEqual([]);

    vi.setSystemTime(Date.now() + 86_400_000);
    data = await (await t.fetch(OVERDUE, await signedInit("GET", OVERDUE))).json();
    expect(data.loans).toHaveLength(1);
    await t.fetch(REMINDERS, await signedInit("POST", REMINDERS, { loanId, reminderDate: isoDay(0), status: "sent" }));
    expect(await reminderRows(t)).toHaveLength(2);
  });

  test("a failed reminder can be upgraded to sent, but never downgraded", async () => {
    const { t, loanId } = await overdueLoan();
    const send = async (status: string) =>
      (await t.fetch(REMINDERS, await signedInit("POST", REMINDERS, { loanId, reminderDate: isoDay(0), status }))).json();
    expect(await send("failed")).toEqual({ result: "recorded" });
    expect(await send("sent")).toEqual({ result: "updated" });
    expect(await send("failed")).toEqual({ result: "duplicate" });
    const rows = await reminderRows(t);
    expect(rows).toHaveLength(1);
    expect(rows[0].status).toBe("sent");
  });

  test("the reminder shows up as activity on the loan for both parties", async () => {
    const { t, alice, bob, loanId } = await overdueLoan();
    await t.fetch(REMINDERS, await signedInit("POST", REMINDERS, { loanId, reminderDate: isoDay(0), status: "sent" }));
    for (const view of [await bob.as.query(api.loans.mine, {}), await alice.as.query(api.loans.incoming, {})]) {
      expect(view[0].isOverdue).toBe(true);
      expect(view[0].activity[0]).toMatchObject({ kind: "reminder", status: "sent" });
    }
  });

  test("a reminder is recorded only for an overdue loan, dated today or yesterday", async () => {
    const { t, alice, loanId } = await overdueLoan(4); // due three days ago
    const post = async (reminderDate: string, id: string = loanId) =>
      t.fetch(REMINDERS, await signedInit("POST", REMINDERS, { loanId: id, reminderDate, status: "sent" }));

    // The caller cannot back-date or post-date a reminder.
    expect((await post(isoDay(-2))).status).toBe(400);
    expect((await post(isoDay(1))).status).toBe(400);
    expect(await reminderRows(t)).toHaveLength(0);

    // Yesterday is accepted: a run that starts before midnight may write back after it.
    expect(await (await post(isoDay(-1))).json()).toEqual({ result: "recorded" });

    // Returned between the fetch and the write-back: nothing is recorded, and
    // it is not an error (200), so one such loan does not fail the whole run.
    await alice.as.mutation(api.loans.markReturned, { loanId });
    await drainScheduled(t);
    const late = await post(isoDay(0));
    expect(late.status).toBe(200);
    expect(await late.json()).toEqual({ result: "skipped_not_overdue" });
    expect(await reminderRows(t)).toHaveLength(1);
  });

  test("a reminder is not recorded for a loan that is still on time", async () => {
    const { t, loanId } = await overdueLoan(1); // due today
    const response = await t.fetch(
      REMINDERS,
      await signedInit("POST", REMINDERS, { loanId, reminderDate: isoDay(0), status: "sent" }),
    );
    expect(await response.json()).toEqual({ result: "skipped_not_overdue" });
    expect(await reminderRows(t)).toHaveLength(0);
  });

  test("invalid input is refused without writing", async () => {
    const { t, loanId } = await overdueLoan();
    const bad = [
      { loanId, reminderDate: "tomorrow", status: "sent" },
      { loanId, reminderDate: isoDay(0), status: "maybe" },
      { reminderDate: isoDay(0), status: "sent" },
      [1, 2, 3],
    ];
    for (const body of bad) {
      expect((await t.fetch(REMINDERS, await signedInit("POST", REMINDERS, body))).status).toBe(400);
    }
    const unknown = await t.fetch(
      REMINDERS,
      await signedInit("POST", REMINDERS, { loanId: "not-a-loan", reminderDate: isoDay(0), status: "sent" }),
    );
    expect(unknown.status).toBe(404);
    expect(await reminderRows(t)).toHaveLength(0);
  });
});

describe("error report write-back", () => {
  test("is idempotent on the execution id and visible to admins only", async () => {
    const { t, alice } = await overdueLoan();
    const report = { executionId: "481", workflowName: "LendLoop: Overdue reminders", nodeName: "Write back", message: "boom" };
    expect(await (await t.fetch(ERRORS, await signedInit("POST", ERRORS, report))).json()).toEqual({ result: "recorded" });
    expect(await (await t.fetch(ERRORS, await signedInit("POST", ERRORS, report))).json()).toEqual({ result: "duplicate" });
    expect(await t.run((ctx) => ctx.db.query("automationErrors").collect())).toHaveLength(1);
    await expect(alice.as.query(api.admin.automationHealth, {})).rejects.toThrow(/Only an admin/);
  });

  test("freshNonce helper produces valid, unique nonces", () => {
    expect(freshNonce()).not.toBe(freshNonce());
  });
});
