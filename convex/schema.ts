import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";
import {
  categoryValidator,
  conditionValidator,
  loanEventValidator,
  loanStatusValidator,
  roleValidator,
} from "./lib/validators";

export default defineSchema({
  // Data minimisation: we keep a first name for display and nothing else from
  // the identity provider. No email, no surname, no avatar.
  users: defineTable({
    tokenIdentifier: v.string(), // issuer|subject from the verified Clerk JWT
    clerkUserId: v.string(), // JWT subject; only used to bootstrap the first admin
    displayName: v.string(),
    role: roleValidator, // the single source of truth for authorisation
    trustedLender: v.boolean(),
  })
    .index("by_token", ["tokenIdentifier"])
    .index("by_clerk_user_id", ["clerkUserId"]),

  tools: defineTable({
    ownerId: v.id("users"),
    name: v.string(),
    category: categoryValidator,
    condition: conditionValidator,
    description: v.string(),
  })
    .index("by_owner", ["ownerId"])
    .index("by_category", ["category"]),

  // One row is a borrow request for its whole life: pending -> approved ->
  // returned, or pending -> declined / cancelled.
  loans: defineTable({
    toolId: v.id("tools"),
    toolName: v.string(), // snapshot, so history survives a removed listing
    ownerId: v.id("users"),
    borrowerId: v.id("users"),
    startDate: v.string(), // YYYY-MM-DD
    endDate: v.string(), // YYYY-MM-DD, inclusive
    status: loanStatusValidator,
    decidedAt: v.optional(v.number()),
    returnedAt: v.optional(v.number()),
  })
    .index("by_tool_and_status", ["toolId", "status"])
    .index("by_borrower", ["borrowerId"])
    .index("by_owner", ["ownerId"])
    .index("by_status_and_end", ["status", "endDate"]),

  // Outbound webhook queue (Convex -> n8n). Written in the same transaction as
  // the loan change, so an event can never be lost or sent for a rolled-back write.
  outbox: defineTable({
    eventId: v.string(),
    loanId: v.id("loans"),
    event: loanEventValidator,
    recipientId: v.id("users"),
    status: v.union(v.literal("pending"), v.literal("delivered"), v.literal("failed")),
    attempts: v.number(),
    lastError: v.optional(v.string()),
    // When the next delivery attempt is due. A pending row well past this has
    // lost its scheduled attempt and is picked up by the sweeper cron.
    nextAttemptAt: v.optional(v.number()),
  }).index("by_status", ["status"]),

  // What automation did for a loan. `key` is unique and makes writes idempotent.
  automationEvents: defineTable({
    loanId: v.id("loans"),
    kind: v.union(v.literal("notification"), v.literal("reminder")),
    event: v.string(),
    status: v.union(v.literal("sent"), v.literal("failed")),
    key: v.string(),
    occurredAt: v.number(),
  })
    .index("by_key", ["key"])
    .index("by_loan", ["loanId"]),

  // Failed n8n executions reported by the error workflow.
  automationErrors: defineTable({
    executionId: v.string(), // idempotency key
    workflowName: v.string(),
    nodeName: v.optional(v.string()),
    message: v.string(),
    reportedAt: v.number(),
  }).index("by_execution", ["executionId"]),

  // Nonces of accepted inbound requests; a repeat inside the window is a replay.
  nonces: defineTable({
    nonce: v.string(),
    expiresAt: v.number(),
  })
    .index("by_nonce", ["nonce"])
    .index("by_expiry", ["expiresAt"]),
});
