import { ConvexError, v } from "convex/values";
import type { Doc } from "./_generated/dataModel";
import { mutation, query } from "./_generated/server";
import { isAdmin, requireUser } from "./lib/auth";
import { LIMITS } from "./lib/constants";
import { todayUTC } from "./lib/dates";
import { availabilityOf, loansOutToday } from "./lib/loans";
import { emitLoanEvent } from "./lib/outbox";
import { categoryValidator, conditionValidator } from "./lib/validators";

const toolFields = {
  name: v.string(),
  category: categoryValidator,
  condition: conditionValidator,
  description: v.string(),
};

/**
 * The only unauthenticated query. Returns name and category of tools that can
 * be borrowed today and deliberately nothing else: no owner, no description.
 */
export const listPublic = query({
  args: {},
  handler: async (ctx) => {
    const out = await loansOutToday(ctx, todayUTC());
    const tools = await ctx.db.query("tools").order("desc").take(LIMITS.listPageSize);
    return tools
      .filter((tool) => !out.has(tool._id))
      .map((tool) => ({ _id: tool._id, name: tool.name, category: tool.category }));
  },
});

/** All tools with availability, for signed-in members. */
export const list = query({
  args: { category: v.optional(categoryValidator) },
  handler: async (ctx, { category }) => {
    const user = await requireUser(ctx);
    const today = todayUTC();

    const tools = category
      ? await ctx.db
          .query("tools")
          .withIndex("by_category", (q) => q.eq("category", category))
          .order("desc")
          .take(LIMITS.listPageSize)
      : await ctx.db.query("tools").order("desc").take(LIMITS.listPageSize);

    const out = await loansOutToday(ctx, today);
    const myRequests = await ctx.db
      .query("loans")
      .withIndex("by_borrower", (q) => q.eq("borrowerId", user._id))
      .collect();
    const requestedByMe = new Set(
      myRequests.filter((l) => l.status === "pending").map((l) => l.toolId),
    );

    return await Promise.all(
      tools.map(async (tool) => {
        const owner = await ctx.db.get(tool.ownerId);
        return {
          _id: tool._id,
          name: tool.name,
          category: tool.category,
          condition: tool.condition,
          description: tool.description,
          ownerName: owner?.displayName ?? "Former member",
          ownerTrusted: owner?.trustedLender ?? false,
          isMine: tool.ownerId === user._id,
          requestedByMe: requestedByMe.has(tool._id),
          availability: availabilityOf(out.get(tool._id), today),
        };
      }),
    );
  },
});

export const mine = query({
  args: {},
  handler: async (ctx) => {
    const user = await requireUser(ctx);
    const today = todayUTC();
    const tools = await ctx.db
      .query("tools")
      .withIndex("by_owner", (q) => q.eq("ownerId", user._id))
      .order("desc")
      .collect();
    const out = await loansOutToday(ctx, today);
    return tools.map((tool) => ({
      _id: tool._id,
      name: tool.name,
      category: tool.category,
      condition: tool.condition,
      description: tool.description,
      availability: availabilityOf(out.get(tool._id), today),
    }));
  },
});

export const create = mutation({
  args: toolFields,
  handler: async (ctx, args) => {
    const user = await requireUser(ctx);
    return await ctx.db.insert("tools", { ownerId: user._id, ...cleanToolInput(args) });
  },
});

export const update = mutation({
  args: { toolId: v.id("tools"), ...toolFields },
  handler: async (ctx, { toolId, ...fields }) => {
    const user = await requireUser(ctx);
    const tool = await ctx.db.get(toolId);
    if (!tool) throw new ConvexError("This listing no longer exists.");
    // Editing is owner-only. Admins moderate by removing, not by rewriting.
    if (tool.ownerId !== user._id) throw new ConvexError("You can only edit your own listings.");
    await ctx.db.patch(toolId, cleanToolInput(fields));
  },
});

/** Owners remove their own listings; admins can remove any listing. */
export const remove = mutation({
  args: { toolId: v.id("tools") },
  handler: async (ctx, { toolId }) => {
    const user = await requireUser(ctx);
    const tool = await ctx.db.get(toolId);
    if (!tool) throw new ConvexError("This listing no longer exists.");
    const isOwner = tool.ownerId === user._id;
    if (!isOwner && !isAdmin(user)) {
      throw new ConvexError("You can only remove your own listings.");
    }

    const today = todayUTC();
    const open: Doc<"loans">[] = [];
    for (const status of ["pending", "approved"] as const) {
      open.push(
        ...(await ctx.db
          .query("loans")
          .withIndex("by_tool_and_status", (q) => q.eq("toolId", toolId).eq("status", status))
          .collect()),
      );
    }
    const isOut = open.some((l) => l.status === "approved" && l.startDate <= today);
    if (isOut && !isAdmin(user)) {
      throw new ConvexError("This tool is out on loan. Mark it returned before removing it.");
    }

    // Close every open request so nobody is left waiting on a deleted tool.
    for (const loan of open) {
      await ctx.db.patch(loan._id, { status: "cancelled", decidedAt: Date.now() });
      await emitLoanEvent(ctx, loan, "listing.removed");
    }
    await ctx.db.delete(toolId);
  },
});

function cleanToolInput(input: {
  name: string;
  category: Doc<"tools">["category"];
  condition: Doc<"tools">["condition"];
  description: string;
}) {
  const name = input.name.trim();
  const description = input.description.trim();
  if (name.length < LIMITS.toolNameMin || name.length > LIMITS.toolNameMax) {
    throw new ConvexError(
      `Name must be ${LIMITS.toolNameMin} to ${LIMITS.toolNameMax} characters.`,
    );
  }
  if (description.length > LIMITS.descriptionMax) {
    throw new ConvexError(`Description must be at most ${LIMITS.descriptionMax} characters.`);
  }
  return { name, description, category: input.category, condition: input.condition };
}
