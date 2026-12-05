import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import type { LoanEvent } from "./constants";

/**
 * Queues a webhook for n8n inside the caller's transaction and schedules its
 * delivery. Call this from every mutation that creates a request or changes
 * its status, so there is exactly one place that decides who gets notified.
 */
export async function emitLoanEvent(
  ctx: MutationCtx,
  loan: Pick<Doc<"loans">, "_id" | "ownerId" | "borrowerId">,
  event: LoanEvent,
): Promise<Id<"outbox">> {
  const outboxId = await ctx.db.insert("outbox", {
    eventId: crypto.randomUUID(),
    loanId: loan._id,
    event,
    recipientId: recipientFor(loan, event),
    status: "pending",
    attempts: 0,
    nextAttemptAt: Date.now(),
  });
  await ctx.scheduler.runAfter(0, internal.notifications.deliver, { outboxId });
  return outboxId;
}

/** The person who needs to hear about the event: always the other party. */
function recipientFor(
  loan: Pick<Doc<"loans">, "ownerId" | "borrowerId">,
  event: LoanEvent,
): Id<"users"> {
  switch (event) {
    case "request.created":
    case "request.cancelled":
      return loan.ownerId;
    case "request.approved":
    case "request.declined":
    case "loan.returned":
    case "listing.removed":
      return loan.borrowerId;
  }
}
