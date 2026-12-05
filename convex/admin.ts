import { ConvexError, v } from "convex/values";
import { internal } from "./_generated/api";
import { mutation, query } from "./_generated/server";
import { requireAdmin } from "./lib/auth";
import { LIMITS } from "./lib/constants";
import { todayUTC } from "./lib/dates";
import { toLoanView } from "./lib/loans";
import { MAX_ATTEMPTS, isStuck } from "./notifications";

// Every function in this file starts with requireAdmin. Removing a listing as
// an admin lives in tools.remove, next to the owner rule it extends.

export const listLoans = query({
  args: {},
  handler: async (ctx) => {
    await requireAdmin(ctx);
    const today = todayUTC();
    const loans = await ctx.db.query("loans").order("desc").take(LIMITS.listPageSize);
    return await Promise.all(loans.map((loan) => toLoanView(ctx, loan, today)));
  },
});

/** Members who have at least one listing, with their trusted status. */
export const listLenders = query({
  args: {},
  handler: async (ctx) => {
    await requireAdmin(ctx);
    const tools = await ctx.db.query("tools").collect();
    const counts = new Map<string, number>();
    for (const tool of tools) counts.set(tool.ownerId, (counts.get(tool.ownerId) ?? 0) + 1);

    const users = await ctx.db.query("users").collect();
    return users
      .filter((u) => counts.has(u._id))
      .map((u) => ({
        _id: u._id,
        displayName: u.displayName,
        trustedLender: u.trustedLender,
        listings: counts.get(u._id) ?? 0,
      }));
  },
});

export const setTrustedLender = mutation({
  args: { userId: v.id("users"), trusted: v.boolean() },
  handler: async (ctx, { userId, trusted }) => {
    await requireAdmin(ctx);
    const user = await ctx.db.get(userId);
    if (!user) throw new ConvexError("This member no longer exists.");
    if (trusted) {
      // The mark is for lenders. Taking it away is always allowed.
      const listing = await ctx.db
        .query("tools")
        .withIndex("by_owner", (q) => q.eq("ownerId", userId))
        .first();
      if (!listing) throw new ConvexError("This member has no listings, so cannot be a Trusted Lender.");
    }
    await ctx.db.patch(userId, { trustedLender: trusted });
  },
});

/** What went wrong in automation recently, so failures are never silent. */
export const automationHealth = query({
  args: {},
  handler: async (ctx) => {
    await requireAdmin(ctx);
    const [failed, pending, errors] = await Promise.all([
      ctx.db.query("outbox").withIndex("by_status", (q) => q.eq("status", "failed")).order("desc").take(20),
      ctx.db.query("outbox").withIndex("by_status", (q) => q.eq("status", "pending")).collect(),
      ctx.db.query("automationErrors").order("desc").take(20),
    ]);
    const now = Date.now();
    const stuck = pending.filter((d) => isStuck(d, now)).length;
    return {
      // Waiting for a first attempt or a scheduled retry.
      pendingDeliveries: pending.length - stuck,
      // Pending well past their due time. The sweeper cron re-queues these
      // within five minutes; a number that stays above zero means it is not running.
      stuckDeliveries: stuck,
      // Failed at least once and waiting for the next scheduled attempt.
      retryingDeliveries: pending
        .filter((d) => d.attempts > 0 && !isStuck(d, now))
        .slice(0, 20)
        .map((d) => ({
          _id: d._id,
          event: d.event,
          attempts: d.attempts,
          maxAttempts: MAX_ATTEMPTS,
          nextAttemptAt: d.nextAttemptAt ?? null,
          lastError: d.lastError ?? "Unknown error",
        })),
      failedDeliveries: failed.map((d) => ({
        _id: d._id,
        event: d.event,
        attempts: d.attempts,
        lastError: d.lastError ?? "Unknown error",
        createdAt: d._creationTime,
      })),
      workflowErrors: errors.map((e) => ({
        _id: e._id,
        workflowName: e.workflowName,
        nodeName: e.nodeName,
        message: e.message,
        reportedAt: e.reportedAt,
      })),
    };
  },
});

/** Re-queue a webhook that ran out of retries, once the cause is fixed. */
export const retryDelivery = mutation({
  args: { outboxId: v.id("outbox") },
  handler: async (ctx, { outboxId }) => {
    await requireAdmin(ctx);
    const delivery = await ctx.db.get(outboxId);
    if (!delivery) throw new ConvexError("This delivery no longer exists.");
    if (delivery.status !== "failed") throw new ConvexError("Only a failed delivery can be retried.");
    await ctx.db.patch(outboxId, {
      status: "pending",
      attempts: 0,
      lastError: undefined,
      nextAttemptAt: Date.now(),
    });
    await ctx.scheduler.runAfter(0, internal.notifications.deliver, { outboxId });
  },
});
