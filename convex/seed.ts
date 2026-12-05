import { internalMutation } from "./_generated/server";
import { todayUTC } from "./lib/dates";
import { emitLoanEvent } from "./lib/outbox";

const DAY_MS = 86_400_000;
const SEED_ISSUER = "seed";

/**
 * Demo data for local development:  npx convex run seed:demo
 *
 * Internal, so it can only be run with deployment credentials. Creates three
 * fictional neighbours (who cannot sign in), a handful of tools, one pending
 * request and one overdue loan, so the reminder workflow has something to do.
 * Safe to run twice: it does nothing if the demo data already exists.
 */
export const demo = internalMutation({
  args: {},
  handler: async (ctx) => {
    const existing = await ctx.db
      .query("users")
      .withIndex("by_token", (q) => q.eq("tokenIdentifier", `${SEED_ISSUER}|maya`))
      .unique();
    if (existing) return "Demo data already present.";

    const person = (name: string, trustedLender = false) =>
      ctx.db.insert("users", {
        tokenIdentifier: `${SEED_ISSUER}|${name.toLowerCase()}`,
        clerkUserId: `${SEED_ISSUER}_${name.toLowerCase()}`,
        displayName: name,
        role: "user",
        trustedLender,
      });
    const maya = await person("Maya", true);
    const jonas = await person("Jonas");
    const priya = await person("Priya");

    const drill = await ctx.db.insert("tools", {
      ownerId: maya,
      name: "Cordless drill",
      category: "power_tools",
      condition: "good",
      description: "18V, two batteries and a bit set.",
    });
    const ladder = await ctx.db.insert("tools", {
      ownerId: maya,
      name: "Extension ladder (6 m)",
      category: "hand_tools",
      condition: "well_used",
      description: "Aluminium. Needs two people to carry.",
    });
    await ctx.db.insert("tools", {
      ownerId: jonas,
      name: "Hedge trimmer",
      category: "garden",
      condition: "like_new",
      description: "Electric, 10 m cable included.",
    });
    await ctx.db.insert("tools", {
      ownerId: jonas,
      name: "Two-person tent",
      category: "camping",
      condition: "good",
      description: "",
    });
    await ctx.db.insert("tools", {
      ownerId: priya,
      name: "Stand mixer",
      category: "kitchen",
      condition: "good",
      description: "With dough hook and whisk.",
    });

    const now = Date.now();
    // Overdue: approved, due back three days ago, not returned.
    await ctx.db.insert("loans", {
      toolId: ladder,
      toolName: "Extension ladder (6 m)",
      ownerId: maya,
      borrowerId: jonas,
      startDate: todayUTC(now - 6 * DAY_MS),
      endDate: todayUTC(now - 3 * DAY_MS),
      status: "approved",
      decidedAt: now - 7 * DAY_MS,
    });
    // Pending: goes through the normal path, so n8n is notified.
    const pending = await ctx.db.insert("loans", {
      toolId: drill,
      toolName: "Cordless drill",
      ownerId: maya,
      borrowerId: priya,
      startDate: todayUTC(now + DAY_MS),
      endDate: todayUTC(now + 3 * DAY_MS),
      status: "pending",
    });
    await emitLoanEvent(ctx, { _id: pending, ownerId: maya, borrowerId: priya }, "request.created");
    return "Demo data created: 3 neighbours, 5 tools, 1 pending request, 1 overdue loan.";
  },
});
