import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";
import { internalAction, internalMutation, internalQuery, type MutationCtx } from "./_generated/server";
import { HEADER_EVENT_ID, HEADER_SIGNATURE, HEADER_TIMESTAMP, signOutbound } from "./lib/hmac";

// Convex -> n8n: delivers queued loan events to the n8n webhook.
//
// Reliability: at-least-once. A failed attempt is retried with backoff; after
// MAX_ATTEMPTS the row is marked failed and shows up on the admin page. An
// attempt that dies without recording a result is picked up by requeueStuck.
// n8n remembers handled event ids for 24 hours, far longer than every retry
// here can take, so a retry does not notify twice; that memory is best-effort
// (see docs/design.md), which is why this is at-least-once and not exactly-once.

export const MAX_ATTEMPTS = 5;
const BACKOFF_MS = [30_000, 2 * 60_000, 10 * 60_000, 30 * 60_000];
const REQUEST_TIMEOUT_MS = 10_000;
/** How long past its due time a pending delivery may sit before it counts as stuck. */
export const STUCK_AFTER_MS = 5 * 60_000;

export function isStuck(delivery: Doc<"outbox">, now: number): boolean {
  return (
    delivery.status === "pending" &&
    (delivery.nextAttemptAt ?? delivery._creationTime) + STUCK_AFTER_MS < now
  );
}

/**
 * Builds the webhook body at send time. Data minimisation: n8n gets what a
 * notification needs and nothing more: a first name to greet, the tool name
 * and the dates. No email, no surname, no description, no other party.
 */
export const getDelivery = internalQuery({
  args: { outboxId: v.id("outbox") },
  handler: async (ctx, { outboxId }) => {
    const delivery = await ctx.db.get(outboxId);
    if (!delivery || delivery.status !== "pending") return null;
    const [loan, recipient] = await Promise.all([
      ctx.db.get(delivery.loanId),
      ctx.db.get(delivery.recipientId),
    ]);
    if (!loan || !recipient) return null;
    return {
      eventId: delivery.eventId,
      payload: {
        eventId: delivery.eventId,
        event: delivery.event,
        loan: {
          id: loan._id,
          toolName: loan.toolName,
          startDate: loan.startDate,
          endDate: loan.endDate,
        },
        recipient: { id: recipient._id, firstName: recipient.displayName },
      },
    };
  },
});

export const deliver = internalAction({
  args: { outboxId: v.id("outbox") },
  handler: async (ctx, { outboxId }) => {
    const delivery = await ctx.runQuery(internal.notifications.getDelivery, { outboxId });
    if (!delivery) return;

    const url = process.env.N8N_WEBHOOK_URL;
    const secret = process.env.N8N_WEBHOOK_SECRET;
    if (!url || !secret) {
      await ctx.runMutation(internal.notifications.recordResult, {
        outboxId,
        ok: false,
        retryable: false,
        error: "N8N_WEBHOOK_URL or N8N_WEBHOOK_SECRET is not set on the Convex deployment.",
      });
      return;
    }

    const body = JSON.stringify(delivery.payload);
    // Signed fresh on every attempt, so a retry is never rejected as stale.
    const timestamp = Math.floor(Date.now() / 1000);
    let ok = false;
    let retryable = true;
    let error: string | undefined;
    try {
      const response = await fetch(url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          [HEADER_TIMESTAMP]: String(timestamp),
          [HEADER_SIGNATURE]: await signOutbound(secret, timestamp, body),
          [HEADER_EVENT_ID]: delivery.eventId,
        },
        body,
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      ok = response.ok;
      if (!ok) {
        error = `n8n responded with HTTP ${response.status}`;
        // A 4xx means n8n rejected us (bad signature, wrong path). Retrying the
        // same request will not help, so fail fast and make it visible.
        retryable = response.status >= 500 || response.status === 408 || response.status === 429;
      }
    } catch (e) {
      error = e instanceof Error ? e.message : "Network error";
    }
    await ctx.runMutation(internal.notifications.recordResult, { outboxId, ok, retryable, error });
  },
});

export const recordResult = internalMutation({
  args: {
    outboxId: v.id("outbox"),
    ok: v.boolean(),
    retryable: v.boolean(),
    error: v.optional(v.string()),
  },
  handler: async (ctx, { outboxId, ok, retryable, error }) => {
    const delivery = await ctx.db.get(outboxId);
    if (!delivery || delivery.status !== "pending") return;
    const attempts = delivery.attempts + 1;

    if (!ok && retryable && attempts < MAX_ATTEMPTS) {
      const delay = BACKOFF_MS[attempts - 1];
      await ctx.db.patch(outboxId, { attempts, lastError: error, nextAttemptAt: Date.now() + delay });
      await ctx.scheduler.runAfter(delay, internal.notifications.deliver, { outboxId });
      return;
    }
    await finish(ctx, delivery, ok, attempts, error);
  },
});

/**
 * Cron, every five minutes. Convex runs a scheduled action at most once, so an
 * attempt that is killed before it records a result would otherwise leave its
 * row pending for ever. Each rescue counts as an attempt, so a delivery that
 * keeps dying still ends as failed and visible instead of looping.
 */
export const requeueStuck = internalMutation({
  args: {},
  handler: async (ctx) => {
    const now = Date.now();
    const pending = await ctx.db
      .query("outbox")
      .withIndex("by_status", (q) => q.eq("status", "pending"))
      .collect();
    let requeued = 0;
    let failed = 0;
    for (const delivery of pending) {
      if (!isStuck(delivery, now)) continue;
      const attempts = delivery.attempts + 1;
      const error = "The delivery attempt ended without reporting a result.";
      if (attempts >= MAX_ATTEMPTS) {
        await finish(ctx, delivery, false, attempts, error);
        failed++;
      } else {
        await ctx.db.patch(delivery._id, { attempts, lastError: error, nextAttemptAt: now });
        await ctx.scheduler.runAfter(0, internal.notifications.deliver, { outboxId: delivery._id });
        requeued++;
      }
    }
    return { requeued, failed };
  },
});

/** Closes a delivery as delivered or failed and records it against the loan. */
async function finish(
  ctx: MutationCtx,
  delivery: Doc<"outbox">,
  ok: boolean,
  attempts: number,
  error: string | undefined,
) {
  await ctx.db.patch(delivery._id, {
    status: ok ? "delivered" : "failed",
    attempts,
    lastError: ok ? undefined : error,
    nextAttemptAt: undefined,
  });
  // Feeds the "Notification sent 2 hours ago" line on the loan.
  const key = `notification:${delivery.eventId}`;
  const existing = await ctx.db
    .query("automationEvents")
    .withIndex("by_key", (q) => q.eq("key", key))
    .unique();
  if (existing) {
    await ctx.db.patch(existing._id, { status: ok ? "sent" : "failed", occurredAt: Date.now() });
  } else {
    await ctx.db.insert("automationEvents", {
      loanId: delivery.loanId,
      kind: "notification",
      event: delivery.event,
      status: ok ? "sent" : "failed",
      key,
      occurredAt: Date.now(),
    });
  }
}
