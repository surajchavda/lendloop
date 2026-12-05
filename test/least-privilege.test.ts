/// <reference types="vite/client" />
import { describe, expect, test } from "vitest";

// Least privilege, checked structurally: what a browser can call at all.
// Anything not on this list is internal, reachable only with deployment
// credentials, the scheduler, or a signed HTTP request from n8n.

const modules = import.meta.glob("../convex/*.ts", { eager: true }) as Record<string, Record<string, unknown>>;

function functionsWhere(flag: "isPublic" | "isInternal"): string[] {
  const names: string[] = [];
  for (const [path, exports] of Object.entries(modules)) {
    const file = path.replace("../convex/", "").replace(".ts", "");
    for (const [name, value] of Object.entries(exports)) {
      if (typeof value === "function" && (value as unknown as Record<string, unknown>)[flag] === true) {
        names.push(`${file}:${name}`);
      }
    }
  }
  return names.sort();
}

describe("Convex API surface", () => {
  test("the functions a browser can call are exactly these", () => {
    expect(functionsWhere("isPublic")).toEqual([
      "admin:automationHealth",
      "admin:listLenders",
      "admin:listLoans",
      "admin:retryDelivery",
      "admin:setTrustedLender",
      "loans:cancel",
      "loans:decide",
      "loans:incoming",
      "loans:markReturned",
      "loans:mine",
      "loans:request",
      "tools:create",
      "tools:list",
      "tools:listPublic",
      "tools:mine",
      "tools:remove",
      "tools:update",
      "users:ensure",
      "users:me",
    ]);
  });

  test("role changes, seeding, webhook delivery and automation write-backs are internal", () => {
    expect(functionsWhere("isInternal")).toEqual([
      "automation:consumeNonce",
      "automation:overdueLoans",
      "automation:purgeExpiredNonces",
      "automation:recordError",
      "automation:recordReminder",
      "notifications:deliver",
      "notifications:getDelivery",
      "notifications:recordResult",
      "notifications:requeueStuck",
      "seed:demo",
      "users:setRole",
    ]);
  });
});
