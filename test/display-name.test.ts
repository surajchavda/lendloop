import { describe, expect, test } from "vitest";
import { api } from "../convex/_generated/api";
import { setup } from "./helpers";

// Clerk's default session token carries no name claim, so the client may pass a
// first name. It must never override a verified claim or carry anything but a name.
function member(t: ReturnType<typeof setup>, claims: { name?: string; givenName?: string }) {
  return t.withIdentity({
    ...claims,
    subject: "user_x",
    issuer: "https://clerk.test",
    tokenIdentifier: "https://clerk.test|user_x",
  });
}
const nameOf = async (as: ReturnType<typeof member>) =>
  (await as.query(api.users.me, {}))?.displayName;

describe("display name", () => {
  test("uses the client's first name when the token has no name claim", async () => {
    const as = member(setup(), {});
    await as.mutation(api.users.ensure, { firstName: "Maya" });
    expect(await nameOf(as)).toBe("Maya");
  });

  test("a verified name claim wins over the argument", async () => {
    const as = member(setup(), { name: "Jonas Example" });
    await as.mutation(api.users.ensure, { firstName: "Mallory" });
    expect(await nameOf(as)).toBe("Jonas");
  });

  test("falls back to Neighbour when there is no name at all", async () => {
    const as = member(setup(), {});
    await as.mutation(api.users.ensure, {});
    expect(await nameOf(as)).toBe("Neighbour");
  });

  test("keeps the first word only, strips markup, caps the length", async () => {
    const as = member(setup(), {});
    await as.mutation(api.users.ensure, { firstName: "  <b>Zoë</b> Smith " });
    expect(await nameOf(as)).toBe("bZoëb");
    await as.mutation(api.users.ensure, { firstName: "a".repeat(200) });
    expect(await nameOf(as)).toHaveLength(40);
    await as.mutation(api.users.ensure, { firstName: "<>" });
    expect(await nameOf(as)).toBe("Neighbour");
  });

  test("a later sign-in refreshes a row created without a name", async () => {
    const as = member(setup(), {});
    await as.mutation(api.users.ensure, {});
    await as.mutation(api.users.ensure, { firstName: "Priya" });
    expect(await nameOf(as)).toBe("Priya");
  });
});
