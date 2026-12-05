import { describe, expect, test } from "vitest";
import { allDelivered } from "../lib/automation-health";

// The admin panel's green badge.
const quiet = { pendingDeliveries: 0, stuckDeliveries: 0, failedDeliveries: [], workflowErrors: [] };

describe("all notifications delivered", () => {
  test("only when nothing is waiting, stuck or failed", () => {
    expect(allDelivered(quiet)).toBe(true);
    expect(allDelivered({ ...quiet, pendingDeliveries: 1 })).toBe(false);
    expect(allDelivered({ ...quiet, stuckDeliveries: 1 })).toBe(false);
    expect(allDelivered({ ...quiet, failedDeliveries: [{}] })).toBe(false);
    expect(allDelivered({ ...quiet, workflowErrors: [{}] })).toBe(false);
  });
});
