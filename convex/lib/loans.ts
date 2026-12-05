import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { rangesOverlap } from "./dates";

export type Availability =
  | { state: "available" }
  | { state: "on_loan"; until: string }
  | { state: "overdue"; since: string };

/** Tools that are physically out today, keyed by tool id. */
export async function loansOutToday(
  ctx: QueryCtx,
  today: string,
): Promise<Map<Id<"tools">, Doc<"loans">>> {
  const approved = await ctx.db
    .query("loans")
    .withIndex("by_status_and_end", (q) => q.eq("status", "approved"))
    .collect();
  const out = new Map<Id<"tools">, Doc<"loans">>();
  for (const loan of approved) {
    if (loan.startDate <= today) out.set(loan.toolId, loan);
  }
  return out;
}

export function availabilityOf(loan: Doc<"loans"> | undefined, today: string): Availability {
  if (!loan) return { state: "available" };
  return loan.endDate < today
    ? { state: "overdue", since: loan.endDate }
    : { state: "on_loan", until: loan.endDate };
}

/**
 * Why a date range cannot be booked, or null when it can.
 *   "overdue": an earlier loan has not come back. Nobody knows when the tool
 *              will be free, so it blocks every later date until it is returned.
 *   "booked":  the range collides with an approved loan.
 */
export async function bookingConflict(
  ctx: QueryCtx,
  toolId: Id<"tools">,
  range: { startDate: string; endDate: string },
  today: string,
): Promise<"overdue" | "booked" | null> {
  const approved = await ctx.db
    .query("loans")
    .withIndex("by_tool_and_status", (q) => q.eq("toolId", toolId).eq("status", "approved"))
    .collect();
  if (approved.some((loan) => loan.endDate < today && loan.startDate <= range.endDate)) {
    return "overdue";
  }
  return approved.some((loan) => rangesOverlap(range, loan)) ? "booked" : null;
}

export const CONFLICT_MESSAGES = {
  overdue: "This tool is overdue from an earlier loan. It can be booked again once it is returned.",
  booked: "This tool is already booked for those dates.",
} as const;

/** A loan as shown to its two parties and to admins. First names only. */
export async function toLoanView(ctx: QueryCtx, loan: Doc<"loans">, today: string) {
  const [owner, borrower, activity] = await Promise.all([
    ctx.db.get(loan.ownerId),
    ctx.db.get(loan.borrowerId),
    ctx.db
      .query("automationEvents")
      .withIndex("by_loan", (q) => q.eq("loanId", loan._id))
      .order("desc")
      .take(3),
  ]);
  return {
    _id: loan._id,
    toolName: loan.toolName,
    startDate: loan.startDate,
    endDate: loan.endDate,
    status: loan.status,
    isOverdue: loan.status === "approved" && loan.endDate < today,
    requestedAt: loan._creationTime,
    ownerName: owner?.displayName ?? "Former member",
    ownerTrusted: owner?.trustedLender ?? false,
    borrowerName: borrower?.displayName ?? "Former member",
    activity: activity.map((e) => ({
      kind: e.kind,
      event: e.event,
      status: e.status,
      occurredAt: e.occurredAt,
    })),
  };
}
