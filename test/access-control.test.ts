import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "../convex/_generated/api";
import { drainScheduled, isoDay, setup, signIn, toolInput } from "./helpers";

// The rules from the brief, checked against the Convex functions directly, so
// they hold no matter what the UI shows or hides.

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

async function world() {
  const t = setup();
  const alice = await signIn(t, "Alice"); // lender
  const bob = await signIn(t, "Bob"); // borrower
  const carol = await signIn(t, "Carol"); // bystander
  const admin = await signIn(t, "Dana");
  await t.mutation(internal.users.setRole, { clerkUserId: admin.subject, role: "admin" });
  const toolId = await alice.as.mutation(api.tools.create, toolInput);
  const loanId = await bob.as.mutation(api.loans.request, {
    toolId,
    startDate: isoDay(1),
    endDate: isoDay(3),
  });
  return { t, alice, bob, carol, admin, toolId, loanId };
}

describe("signed-out visitors", () => {
  test("can read the public list, which exposes name and category only", async () => {
    const { t } = await world();
    const tools = await t.query(api.tools.listPublic, {});
    expect(tools).toHaveLength(1);
    expect(Object.keys(tools[0]).sort()).toEqual(["_id", "category", "name"]);
    await drainScheduled(t);
  });

  test("cannot call any member or admin function", async () => {
    const { t, toolId, loanId } = await world();
    const range = { startDate: isoDay(5), endDate: isoDay(6) };
    await expect(t.query(api.tools.list, {})).rejects.toThrow(/sign in/);
    await expect(t.query(api.tools.mine, {})).rejects.toThrow(/sign in/);
    await expect(t.query(api.loans.mine, {})).rejects.toThrow(/sign in/);
    await expect(t.query(api.loans.incoming, {})).rejects.toThrow(/sign in/);
    await expect(t.query(api.admin.listLoans, {})).rejects.toThrow(/sign in/);
    await expect(t.mutation(api.tools.create, toolInput)).rejects.toThrow(/sign in/);
    await expect(t.mutation(api.tools.remove, { toolId })).rejects.toThrow(/sign in/);
    await expect(t.mutation(api.loans.request, { toolId, ...range })).rejects.toThrow(/sign in/);
    await expect(t.mutation(api.loans.decide, { loanId, decision: "approved" })).rejects.toThrow(/sign in/);
    await expect(t.mutation(api.loans.markReturned, { loanId })).rejects.toThrow(/sign in/);
    await drainScheduled(t);
  });

  test("a valid token without a user row is still refused", async () => {
    const t = setup();
    const stranger = t.withIdentity({ subject: "user_x", tokenIdentifier: "https://clerk.test|user_x" });
    await expect(stranger.query(api.tools.list, {})).rejects.toThrow(/sign in/);
  });
});

describe("listings", () => {
  test("a user cannot edit another user's listing", async () => {
    const { t, bob, toolId } = await world();
    await expect(
      bob.as.mutation(api.tools.update, { toolId, ...toolInput, name: "Mine now" }),
    ).rejects.toThrow(/only edit your own/);
    await drainScheduled(t);
  });

  test("a user cannot remove another user's listing", async () => {
    const { t, bob, alice, toolId } = await world();
    await expect(bob.as.mutation(api.tools.remove, { toolId })).rejects.toThrow(/only remove your own/);
    expect(await alice.as.query(api.tools.mine, {})).toHaveLength(1);
    await drainScheduled(t);
  });

  test("the owner can edit and remove their own listing", async () => {
    const { t, alice, bob, toolId } = await world();
    await alice.as.mutation(api.tools.update, { toolId, ...toolInput, name: "Hammer drill" });
    expect((await alice.as.query(api.tools.mine, {}))[0].name).toBe("Hammer drill");
    await alice.as.mutation(api.tools.remove, { toolId });
    expect(await alice.as.query(api.tools.mine, {})).toHaveLength(0);
    // The pending request on it was closed, not orphaned.
    expect((await bob.as.query(api.loans.mine, {}))[0].status).toBe("cancelled");
    await drainScheduled(t);
  });

  test("an admin can remove any listing but cannot edit it", async () => {
    const { t, admin, alice, toolId } = await world();
    await expect(
      admin.as.mutation(api.tools.update, { toolId, ...toolInput, name: "Edited" }),
    ).rejects.toThrow(/only edit your own/);
    await admin.as.mutation(api.tools.remove, { toolId });
    expect(await alice.as.query(api.tools.mine, {})).toHaveLength(0);
    await drainScheduled(t);
  });

  test("input is validated on the server", async () => {
    const { t, alice } = await world();
    await expect(alice.as.mutation(api.tools.create, { ...toolInput, name: " " })).rejects.toThrow(/Name must be/);
    await expect(
      alice.as.mutation(api.tools.create, { ...toolInput, description: "x".repeat(281) }),
    ).rejects.toThrow(/Description/);
    await drainScheduled(t);
  });
});

describe("borrow requests", () => {
  test("only the tool's owner can approve or decline", async () => {
    const { t, bob, carol, admin, alice, loanId } = await world();
    for (const actor of [bob, carol, admin]) {
      await expect(
        actor.as.mutation(api.loans.decide, { loanId, decision: "approved" }),
      ).rejects.toThrow(/Only the owner/);
      await expect(
        actor.as.mutation(api.loans.decide, { loanId, decision: "declined" }),
      ).rejects.toThrow(/Only the owner/);
    }
    await alice.as.mutation(api.loans.decide, { loanId, decision: "approved" });
    expect((await bob.as.query(api.loans.mine, {}))[0].status).toBe("approved");
    await drainScheduled(t);
  });

  test("only the borrower can cancel their request", async () => {
    const { t, alice, carol, bob, loanId } = await world();
    await expect(alice.as.mutation(api.loans.cancel, { loanId })).rejects.toThrow(/only cancel your own/);
    await expect(carol.as.mutation(api.loans.cancel, { loanId })).rejects.toThrow(/only cancel your own/);
    await bob.as.mutation(api.loans.cancel, { loanId });
    expect((await bob.as.query(api.loans.mine, {}))[0].status).toBe("cancelled");
    await drainScheduled(t);
  });

  test("only the lender can mark a loan returned, not the borrower, a bystander or an admin", async () => {
    const { t, alice, bob, carol, admin, loanId } = await world();
    await alice.as.mutation(api.loans.decide, { loanId, decision: "approved" });
    await expect(bob.as.mutation(api.loans.markReturned, { loanId })).rejects.toThrow(/Only the owner/);
    await expect(carol.as.mutation(api.loans.markReturned, { loanId })).rejects.toThrow(/Only the owner/);
    // Least privilege: the brief gives admins three powers and this is not one.
    await expect(admin.as.mutation(api.loans.markReturned, { loanId })).rejects.toThrow(/Only the owner/);
    await alice.as.mutation(api.loans.markReturned, { loanId });
    expect((await bob.as.query(api.loans.mine, {}))[0].status).toBe("returned");
    await drainScheduled(t);
  });

  test("a user sees only loans they are part of", async () => {
    const { t, alice, bob, carol } = await world();
    expect(await bob.as.query(api.loans.mine, {})).toHaveLength(1);
    expect(await alice.as.query(api.loans.incoming, {})).toHaveLength(1);
    expect(await alice.as.query(api.loans.mine, {})).toHaveLength(0);
    expect(await carol.as.query(api.loans.mine, {})).toHaveLength(0);
    expect(await carol.as.query(api.loans.incoming, {})).toHaveLength(0);
    await drainScheduled(t);
  });

  test("business rules: own tool, bad dates, duplicates, double booking", async () => {
    const { t, alice, bob, carol, toolId, loanId } = await world();
    const range = { startDate: isoDay(1), endDate: isoDay(3) };
    await expect(alice.as.mutation(api.loans.request, { toolId, ...range })).rejects.toThrow(/your own tool/);
    await expect(bob.as.mutation(api.loans.request, { toolId, ...range })).rejects.toThrow(/already have a pending/);
    await expect(
      carol.as.mutation(api.loans.request, { toolId, startDate: isoDay(-1), endDate: isoDay(1) }),
    ).rejects.toThrow(/in the past/);
    await expect(
      carol.as.mutation(api.loans.request, { toolId, startDate: isoDay(3), endDate: isoDay(2) }),
    ).rejects.toThrow(/on or after/);
    await expect(
      carol.as.mutation(api.loans.request, { toolId, startDate: "2026-02-30", endDate: "2026-03-01" }),
    ).rejects.toThrow(/valid dates/);
    await expect(
      carol.as.mutation(api.loans.request, { toolId, startDate: isoDay(1), endDate: isoDay(40) }),
    ).rejects.toThrow(/at most 30 days/);

    // Carol asks for overlapping days; approving Bob declines Carol automatically.
    await carol.as.mutation(api.loans.request, { toolId, startDate: isoDay(2), endDate: isoDay(4) });
    await alice.as.mutation(api.loans.decide, { loanId, decision: "approved" });
    expect((await carol.as.query(api.loans.mine, {}))[0].status).toBe("declined");
    await expect(
      carol.as.mutation(api.loans.request, { toolId, startDate: isoDay(3), endDate: isoDay(5) }),
    ).rejects.toThrow(/already booked/);
    await expect(alice.as.mutation(api.loans.decide, { loanId, decision: "declined" })).rejects.toThrow(
      /already been handled/,
    );
    await drainScheduled(t);
  });

  test("a tool that is out today is hidden from the public list and blocks removal", async () => {
    const { t, alice, bob, toolId } = await world();
    const loanId = await bob.as
      .mutation(api.loans.cancel, { loanId: (await bob.as.query(api.loans.mine, {}))[0]._id })
      .then(() => bob.as.mutation(api.loans.request, { toolId, startDate: isoDay(0), endDate: isoDay(2) }));
    await alice.as.mutation(api.loans.decide, { loanId, decision: "approved" });

    expect(await t.query(api.tools.listPublic, {})).toHaveLength(0);
    expect((await bob.as.query(api.tools.list, {}))[0].availability.state).toBe("on_loan");
    await expect(alice.as.mutation(api.tools.remove, { toolId })).rejects.toThrow(/out on loan/);
    await drainScheduled(t);
  });

  test("an overdue tool cannot be booked for any later dates until it is returned", async () => {
    const { t, alice, bob, carol, toolId } = await world();
    await bob.as.mutation(api.loans.cancel, { loanId: (await bob.as.query(api.loans.mine, {}))[0]._id });
    const loanId = await bob.as.mutation(api.loans.request, { toolId, startDate: isoDay(0), endDate: isoDay(1) });
    // Carol asks for later days before anything is overdue: allowed.
    const later = await carol.as.mutation(api.loans.request, { toolId, startDate: isoDay(5), endDate: isoDay(6) });
    await alice.as.mutation(api.loans.decide, { loanId, decision: "approved" });

    // Three days on, Bob has not brought the tool back.
    vi.setSystemTime(Date.now() + 3 * 86_400_000);
    expect((await carol.as.query(api.tools.list, {}))[0].availability.state).toBe("overdue");
    // A new request for later dates is refused, and Carol's earlier one cannot be approved.
    const dave = await signIn(t, "Dave");
    await expect(
      dave.as.mutation(api.loans.request, { toolId, startDate: isoDay(1), endDate: isoDay(2) }),
    ).rejects.toThrow(/overdue/);
    await expect(alice.as.mutation(api.loans.decide, { loanId: later, decision: "approved" })).rejects.toThrow(/overdue/);

    // Once it is back, later dates open up again.
    await alice.as.mutation(api.loans.markReturned, { loanId });
    await alice.as.mutation(api.loans.decide, { loanId: later, decision: "approved" });
    await drainScheduled(t);
  });
});

describe("admin-only actions", () => {
  test("reject ordinary users", async () => {
    const { t, alice, bob } = await world();
    await expect(bob.as.query(api.admin.listLoans, {})).rejects.toThrow(/Only an admin/);
    await expect(bob.as.query(api.admin.listLenders, {})).rejects.toThrow(/Only an admin/);
    await expect(bob.as.query(api.admin.automationHealth, {})).rejects.toThrow(/Only an admin/);
    await expect(
      bob.as.mutation(api.admin.setTrustedLender, { userId: bob.userId, trusted: true }),
    ).rejects.toThrow(/Only an admin/);
    await expect(
      alice.as.mutation(api.admin.setTrustedLender, { userId: alice.userId, trusted: true }),
    ).rejects.toThrow(/Only an admin/);
    await drainScheduled(t);
  });

  test("work for an admin", async () => {
    const { t, admin, alice, bob } = await world();
    expect(await admin.as.query(api.admin.listLoans, {})).toHaveLength(1);
    const lenders = await admin.as.query(api.admin.listLenders, {});
    expect(lenders.map((l) => l.displayName)).toEqual(["Alice"]);

    await admin.as.mutation(api.admin.setTrustedLender, { userId: alice.userId, trusted: true });
    expect((await bob.as.query(api.tools.list, {}))[0].ownerTrusted).toBe(true);
    await drainScheduled(t);
  });

  test("Trusted Lender can only be given to a member who lends something", async () => {
    const { t, admin, alice, bob } = await world();
    await expect(
      admin.as.mutation(api.admin.setTrustedLender, { userId: bob.userId, trusted: true }),
    ).rejects.toThrow(/has no listings/);
    // Taking the mark away always works, even after the lender removed their listings.
    await admin.as.mutation(api.admin.setTrustedLender, { userId: alice.userId, trusted: true });
    await admin.as.mutation(api.admin.setTrustedLender, { userId: alice.userId, trusted: false });
    await drainScheduled(t);
  });

  test("role cannot be changed from the client", async () => {
    // setRole is an internal function, so it is absent from the public API.
    expect("setRole" in api.users).toBe(false);
    const { t, bob } = await world();
    await bob.as.mutation(api.users.ensure, {});
    expect((await bob.as.query(api.users.me, {}))?.role).toBe("user");
    await drainScheduled(t);
  });
});

describe("privacy of member data", () => {
  test("only a first name is stored and shown", async () => {
    const { t, bob, alice } = await world();
    const [tool] = await bob.as.query(api.tools.list, {});
    expect(tool.ownerName).toBe("Alice");
    const user = await t.run((ctx) => ctx.db.get(alice.userId));
    expect(Object.keys(user!).sort()).toEqual(
      ["_creationTime", "_id", "clerkUserId", "displayName", "role", "tokenIdentifier", "trustedLender"].sort(),
    );
    await drainScheduled(t);
  });
});
