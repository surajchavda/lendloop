import { ConvexError, v } from "convex/values";
import { internalMutation, mutation, query } from "./_generated/server";
import { getCurrentUser } from "./lib/auth";
import { roleValidator } from "./lib/validators";

/**
 * Called by the client once after sign-in. Creates the caller's user row (as a
 * plain `user`) or refreshes the display name. Identity and role never come
 * from arguments: they come from the verified JWT. The one argument is a first
 * name, used only when the token carries no name claim (Clerk's default
 * session token does not). It is a self-chosen display label and grants nothing.
 */
export const ensure = mutation({
  args: { firstName: v.optional(v.string()) },
  handler: async (ctx, { firstName }) => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) throw new ConvexError("Please sign in to continue.");

    const displayName = firstNameOf(identity.givenName ?? identity.name ?? firstName);
    const existing = await getCurrentUser(ctx);
    if (existing) {
      if (existing.displayName !== displayName) {
        await ctx.db.patch(existing._id, { displayName });
      }
      return existing._id;
    }
    return await ctx.db.insert("users", {
      tokenIdentifier: identity.tokenIdentifier,
      clerkUserId: identity.subject,
      displayName,
      role: "user",
      trustedLender: false,
    });
  },
});

export const me = query({
  args: {},
  handler: async (ctx) => {
    const user = await getCurrentUser(ctx);
    if (!user) return null;
    return {
      _id: user._id,
      displayName: user.displayName,
      role: user.role,
      trustedLender: user.trustedLender,
    };
  },
});

/**
 * Role changes are internal: they can only be run with deployment credentials
 * (`npx convex run users:setRole ...` or the Convex dashboard), never from a
 * browser. This is how the first admin is created.
 */
export const setRole = internalMutation({
  args: { clerkUserId: v.string(), role: roleValidator },
  handler: async (ctx, { clerkUserId, role }) => {
    const user = await ctx.db
      .query("users")
      .withIndex("by_clerk_user_id", (q) => q.eq("clerkUserId", clerkUserId))
      .unique();
    if (!user) {
      throw new ConvexError("No such user. They must sign in to LendLoop once first.");
    }
    await ctx.db.patch(user._id, { role });
    return { userId: user._id, role };
  },
});

function firstNameOf(name: string | undefined): string {
  // Letters, marks, apostrophes and hyphens only: this is shown to other members.
  const first = name?.trim().split(/\s+/)[0]?.replace(/[^\p{L}\p{M}'’-]/gu, "");
  return first ? first.slice(0, 40) : "Neighbour";
}
