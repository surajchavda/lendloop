import { ConvexError, v } from "convex/values";
import { mutation, query } from "./_generated/server";
import { requireUser } from "./lib/auth";
import { LIMITS } from "./lib/constants";
import { daysBetween, isIsoDate, rangesOverlap, todayUTC } from "./lib/dates";
import { CONFLICT_MESSAGES, bookingConflict, toLoanView } from "./lib/loans";
import { emitLoanEvent } from "./lib/outbox";

/** Ask to borrow someone else's tool for an inclusive date range. */
export const request = mutation({
  args: { toolId: v.id("tools"), startDate: v.string(), endDate: v.string() },
  handler: async (ctx, { toolId, startDate, endDate }) => {
    const user = await requireUser(ctx);
    const today = todayUTC();

    if (!isIsoDate(startDate) || !isIsoDate(endDate)) {
      throw new ConvexError("Please choose valid dates.");
    }
    if (startDate < today) throw new ConvexError("The start date cannot be in the past.");
    if (endDate < startDate) throw new ConvexError("The end date must be on or after the start date.");
    if (daysBetween(startDate, endDate) + 1 > LIMITS.maxLoanDays) {
      throw new ConvexError(`A loan can be at most ${LIMITS.maxLoanDays} days.`);
    }

    const tool = await ctx.db.get(toolId);
    if (!tool) throw new ConvexError("This listing no longer exists.");
    if (tool.ownerId === user._id) throw new ConvexError("You cannot borrow your own tool.");

    const pending = await ctx.db
      .query("loans")
      .withIndex("by_tool_and_status", (q) => q.eq("toolId", toolId).eq("status", "pending"))
      .collect();
    if (pending.some((l) => l.borrowerId === user._id)) {
      throw new ConvexError("You already have a pending request for this tool.");
    }
    const conflict = await bookingConflict(ctx, toolId, { startDate, endDate }, today);
    if (conflict) throw new ConvexError(CONFLICT_MESSAGES[conflict]);

    const loanId = await ctx.db.insert("loans", {
      toolId,
      toolName: tool.name,
      ownerId: tool.ownerId,
      borrowerId: user._id,
      startDate,
      endDate,
      status: "pending",
    });
    await emitLoanEvent(ctx, { _id: loanId, ownerId: tool.ownerId, borrowerId: user._id }, "request.created");
    return loanId;
  },
});

/** Approve or decline a pending request. Only the tool's owner may decide. */
export const decide = mutation({
  args: {
    loanId: v.id("loans"),
    decision: v.union(v.literal("approved"), v.literal("declined")),
  },
  handler: async (ctx, { loanId, decision }) => {
    const user = await requireUser(ctx);
    const loan = await ctx.db.get(loanId);
    if (!loan) throw new ConvexError("This request no longer exists.");
    if (loan.ownerId !== user._id) {
      throw new ConvexError("Only the owner of the tool can respond to this request.");
    }
    if (loan.status !== "pending") throw new ConvexError("This request has already been handled.");

    const now = Date.now();
    if (decision === "declined") {
      await ctx.db.patch(loanId, { status: "declined", decidedAt: now });
      await emitLoanEvent(ctx, loan, "request.declined");
      return;
    }

    const today = todayUTC(now);
    if (loan.endDate < today) throw new ConvexError("The requested dates have already passed.");
    const conflict = await bookingConflict(ctx, loan.toolId, loan, today);
    if (conflict) throw new ConvexError(CONFLICT_MESSAGES[conflict]);
    await ctx.db.patch(loanId, { status: "approved", decidedAt: now });
    await emitLoanEvent(ctx, loan, "request.approved");

    // Other pending requests for the same days can no longer be approved, so
    // decline them now instead of leaving their borrowers waiting.
    const others = await ctx.db
      .query("loans")
      .withIndex("by_tool_and_status", (q) => q.eq("toolId", loan.toolId).eq("status", "pending"))
      .collect();
    for (const other of others) {
      if (rangesOverlap(other, loan)) {
        await ctx.db.patch(other._id, { status: "declined", decidedAt: now });
        await emitLoanEvent(ctx, other, "request.declined");
      }
    }
  },
});

/** A borrower withdraws their own request while it is still pending. */
export const cancel = mutation({
  args: { loanId: v.id("loans") },
  handler: async (ctx, { loanId }) => {
    const user = await requireUser(ctx);
    const loan = await ctx.db.get(loanId);
    if (!loan) throw new ConvexError("This request no longer exists.");
    if (loan.borrowerId !== user._id) throw new ConvexError("You can only cancel your own requests.");
    if (loan.status !== "pending") throw new ConvexError("Only a pending request can be cancelled.");
    await ctx.db.patch(loanId, { status: "cancelled", decidedAt: Date.now() });
    await emitLoanEvent(ctx, loan, "request.cancelled");
  },
});

/**
 * The lender confirms the tool is back. Nobody else can: not the borrower (the
 * person who gets the tool back is the one who can vouch for it) and not an
 * admin (the brief gives admins three powers, and this is not one of them).
 */
export const markReturned = mutation({
  args: { loanId: v.id("loans") },
  handler: async (ctx, { loanId }) => {
    const user = await requireUser(ctx);
    const loan = await ctx.db.get(loanId);
    if (!loan) throw new ConvexError("This loan no longer exists.");
    if (loan.ownerId !== user._id) {
      throw new ConvexError("Only the owner of the tool can mark it returned.");
    }
    if (loan.status !== "approved") throw new ConvexError("Only an approved loan can be marked returned.");
    await ctx.db.patch(loanId, { status: "returned", returnedAt: Date.now() });
    await emitLoanEvent(ctx, loan, "loan.returned");
  },
});

/** Requests the caller made as a borrower. */
export const mine = query({
  args: {},
  handler: async (ctx) => {
    const user = await requireUser(ctx);
    const today = todayUTC();
    const loans = await ctx.db
      .query("loans")
      .withIndex("by_borrower", (q) => q.eq("borrowerId", user._id))
      .order("desc")
      .take(LIMITS.listPageSize);
    return await Promise.all(loans.map((loan) => toLoanView(ctx, loan, today)));
  },
});

/** Requests on the caller's own tools. */
export const incoming = query({
  args: {},
  handler: async (ctx) => {
    const user = await requireUser(ctx);
    const today = todayUTC();
    const loans = await ctx.db
      .query("loans")
      .withIndex("by_owner", (q) => q.eq("ownerId", user._id))
      .order("desc")
      .take(LIMITS.listPageSize);
    return await Promise.all(loans.map((loan) => toLoanView(ctx, loan, today)));
  },
});
