import { v } from "convex/values";
import { internalMutation, internalQuery } from "./_generated/server";
import { daysBetween, todayUTC } from "./lib/dates";

// Backing functions for the n8n-facing HTTP endpoints in http.ts. All internal:
// the only way in from outside is a correctly signed HTTP request.

/**
 * Records a nonce. Returns false when it was already used, which means the
 * request is a replay. Runs as a transaction, so two copies of the same
 * request cannot both pass.
 */
export const consumeNonce = internalMutation({
  args: { nonce: v.string(), expiresAt: v.number() },
  handler: async (ctx, { nonce, expiresAt }) => {
    const seen = await ctx.db
      .query("nonces")
      .withIndex("by_nonce", (q) => q.eq("nonce", nonce))
      .unique();
    if (seen) return false;
    await ctx.db.insert("nonces", { nonce, expiresAt });
    return true;
  },
});

/** Daily cron: nonces only matter while their timestamp is still acceptable. */
export const purgeExpiredNonces = internalMutation({
  args: {},
  handler: async (ctx) => {
    const expired = await ctx.db
      .query("nonces")
      .withIndex("by_expiry", (q) => q.lt("expiresAt", Date.now()))
      .take(1000);
    for (const row of expired) await ctx.db.delete(row._id);
    return expired.length;
  },
});

/**
 * Approved loans past their end date that have not had a reminder today.
 * Skipping already-reminded loans means a second run on the same day sends
 * nothing, so the sending itself is idempotent and not only the record.
 */
export const overdueLoans = internalQuery({
  args: {},
  handler: async (ctx) => {
    const asOf = todayUTC();
    const overdue = await ctx.db
      .query("loans")
      .withIndex("by_status_and_end", (q) => q.eq("status", "approved").lt("endDate", asOf))
      .collect();

    const loans = [];
    for (const loan of overdue) {
      const reminded = await ctx.db
        .query("automationEvents")
        .withIndex("by_key", (q) => q.eq("key", reminderKey(loan._id, asOf)))
        .unique();
      if (reminded?.status === "sent") continue;
      const borrower = await ctx.db.get(loan.borrowerId);
      if (!borrower) continue;
      loans.push({
        loanId: loan._id,
        toolName: loan.toolName,
        dueDate: loan.endDate,
        daysOverdue: daysBetween(loan.endDate, asOf),
        borrower: { id: borrower._id, firstName: borrower.displayName },
      });
    }
    return { asOf, loans };
  },
});

/**
 * Write-back from the overdue workflow. Idempotent on (loan, day): a retried
 * or duplicated request finds the existing row and changes nothing.
 *
 * The caller is not trusted beyond its signature. It supplies the day, so the
 * day must be today or yesterday (a run can start before midnight UTC and
 * write back after it), and the loan must really be approved and overdue on
 * that day. A loan returned between the fetch and the write-back is skipped
 * quietly: that is a race, not a failure.
 */
export const recordReminder = internalMutation({
  args: {
    loanId: v.string(),
    reminderDate: v.string(),
    status: v.union(v.literal("sent"), v.literal("failed")),
  },
  handler: async (ctx, { loanId, reminderDate, status }) => {
    const id = ctx.db.normalizeId("loans", loanId);
    const loan = id ? await ctx.db.get(id) : null;
    if (!id || !loan) return { result: "unknown_loan" as const };

    const today = todayUTC();
    if (reminderDate > today || daysBetween(reminderDate, today) > 1) {
      return { result: "date_out_of_range" as const };
    }
    if (loan.status !== "approved" || loan.endDate >= reminderDate) {
      return { result: "skipped_not_overdue" as const };
    }

    const key = reminderKey(id, reminderDate);
    const existing = await ctx.db
      .query("automationEvents")
      .withIndex("by_key", (q) => q.eq("key", key))
      .unique();
    if (existing) {
      // The one allowed change: a failed attempt followed by a successful one.
      if (existing.status === "failed" && status === "sent") {
        await ctx.db.patch(existing._id, { status, occurredAt: Date.now() });
        return { result: "updated" as const };
      }
      return { result: "duplicate" as const };
    }
    await ctx.db.insert("automationEvents", {
      loanId: id,
      kind: "reminder",
      event: "loan.overdue",
      status,
      key,
      occurredAt: Date.now(),
    });
    return { result: "recorded" as const };
  },
});

/** Write-back from the n8n error workflow. Idempotent on the execution id. */
export const recordError = internalMutation({
  args: {
    executionId: v.string(),
    workflowName: v.string(),
    nodeName: v.optional(v.string()),
    message: v.string(),
  },
  handler: async (ctx, args) => {
    const existing = await ctx.db
      .query("automationErrors")
      .withIndex("by_execution", (q) => q.eq("executionId", args.executionId))
      .unique();
    if (existing) return { result: "duplicate" as const };
    await ctx.db.insert("automationErrors", { ...args, reportedAt: Date.now() });
    return { result: "recorded" as const };
  },
});

function reminderKey(loanId: string, date: string): string {
  return `reminder:${loanId}:${date}`;
}
