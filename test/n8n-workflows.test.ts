import nodeCrypto from "node:crypto";
import { Buffer } from "node:buffer";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api } from "../convex/_generated/api";
import { signOutbound } from "../convex/lib/hmac";
import { CODE_NODES, loadCode } from "../scripts/build-workflows.mjs";
import {
  AUTOMATION_SECRET,
  ERROR_REPORT_SECRET,
  WEBHOOK_SECRET,
  drainScheduled,
  isoDay,
  setup,
  signIn,
  toolInput,
  type TestConvex,
} from "./helpers";

// Runs the JavaScript of the n8n Code nodes, taken from the exported workflow
// JSON, against the real Convex functions. This proves the two halves of the
// integration agree on signing, replay protection and idempotency without
// needing a running n8n. (docs/verification.md lists what was also checked in a live n8n.)

const WORKFLOW_DIR = join(process.cwd(), "n8n", "workflows");

// Node outputs are free-form JSON, as they are inside n8n.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Data = Record<string, any>;
type Item = { json: Data };
type HttpRequest = { method: string; url: string; headers: Record<string, string>; body?: string };
type HttpHandler = (request: HttpRequest) => Promise<{ statusCode: number; body: string }>;

function workflow(file: string) {
  return JSON.parse(readFileSync(join(WORKFLOW_DIR, file), "utf8"));
}

function codeOf(file: string, nodeName: string): string {
  const node = workflow(file).nodes.find((n: { name: string }) => n.name === nodeName);
  if (!node) throw new Error(`No node "${nodeName}" in ${file}`);
  return node.parameters.jsCode;
}

const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;

/** Executes a Code node the way n8n does: globals in scope, helpers on `this`. */
async function runNode(
  file: string,
  nodeName: string,
  opts: {
    items?: Item[];
    env?: Record<string, string>;
    staticData?: Data;
    rawBody?: string;
    http?: HttpHandler;
  },
): Promise<Item[]> {
  const items = opts.items ?? [];
  const fn = new AsyncFunction(
    "$input",
    "$env",
    "$getWorkflowStaticData",
    "require",
    "Buffer",
    "console",
    codeOf(file, nodeName),
  );
  const helpers = {
    getBinaryDataBuffer: async () => Buffer.from(opts.rawBody ?? "", "utf8"),
    httpRequest: async (request: HttpRequest) => {
      if (!opts.http) throw new Error("unexpected HTTP request");
      return opts.http(request);
    },
  };
  return await fn.call(
    { helpers },
    { first: () => items[0], all: () => items },
    opts.env ?? {},
    () => opts.staticData ?? {},
    (name: string) => {
      if (name !== "crypto") throw new Error(`Module not allowed: ${name}`);
      return nodeCrypto;
    },
    Buffer,
    { log: () => {}, error: () => {} },
  );
}

const N8N_ENV = {
  LENDLOOP_WEBHOOK_SECRET: WEBHOOK_SECRET,
  LENDLOOP_AUTOMATION_SECRET: AUTOMATION_SECRET,
  LENDLOOP_ERROR_REPORT_SECRET: ERROR_REPORT_SECRET,
  LENDLOOP_CONVEX_SITE_URL: "http://convex.test/",
};

/** Routes the Code node's HTTP calls into the Convex HTTP actions under test. */
function convexHttp(t: TestConvex, log: HttpRequest[] = []): HttpHandler {
  return async (request) => {
    log.push(request);
    const path = request.url.replace("http://convex.test", "");
    const response = await t.fetch(path, {
      method: request.method,
      headers: request.headers,
      body: request.body,
    });
    return { statusCode: response.status, body: await response.text() };
  };
}

/**
 * Waits for work that sleeps between retries: keeps advancing the fake clock
 * until the promise settles, however many awaits sit between the sleeps.
 */
async function settle<T>(work: Promise<T>): Promise<T> {
  let done = false;
  const tracked = work.finally(() => {
    done = true;
  });
  tracked.catch(() => {});
  while (!done) await vi.advanceTimersByTimeAsync(1000);
  return tracked;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubEnv("AUTOMATION_SECRET", AUTOMATION_SECRET);
  vi.stubEnv("ERROR_REPORT_SECRET", ERROR_REPORT_SECRET);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

describe("exported workflow files", () => {
  const files = readdirSync(WORKFLOW_DIR).filter((f) => f.endsWith(".json"));

  test("there are three: two automations and the error workflow", () => {
    expect(files.sort()).toEqual(["error-handler.json", "overdue-reminders.json", "request-notification.json"]);
  });

  test("Code nodes match their reviewed sources in n8n/code", () => {
    for (const [file, nodes] of Object.entries(CODE_NODES)) {
      for (const [nodeName, source] of Object.entries(nodes)) {
        expect(codeOf(file, nodeName), `${file} / ${nodeName}: run npm run n8n:build`).toBe(loadCode(source));
      }
    }
  });

  test("contain no secrets or credentials, only references to environment variables", () => {
    for (const file of files) {
      const text = readFileSync(join(WORKFLOW_DIR, file), "utf8");
      expect(text, file).not.toMatch(/[0-9a-f]{32,}/i); // no key-like hex strings
      expect(text, file).not.toMatch(/"credentials"\s*:/);
      expect(text, file).not.toMatch(/Bearer\s+[A-Za-z0-9]/);
      expect(text, file).not.toMatch(/https?:\/\/(?!convex\.test)[^"'\s\\]+/); // no hard-coded hosts
      const secretsUsed = text.match(/LENDLOOP_[A-Z_]*SECRET/g) ?? [];
      for (const name of secretsUsed) expect(text).toContain(`$env.${name}`);
    }
  });

  test("each workflow reads only the one secret it needs", () => {
    const secretsIn = (file: string) =>
      [...new Set(readFileSync(join(WORKFLOW_DIR, file), "utf8").match(/LENDLOOP_[A-Z_]*SECRET/g) ?? [])];
    expect(secretsIn("request-notification.json")).toEqual(["LENDLOOP_WEBHOOK_SECRET"]);
    expect(secretsIn("overdue-reminders.json")).toEqual(["LENDLOOP_AUTOMATION_SECRET"]);
    expect(secretsIn("error-handler.json")).toEqual(["LENDLOOP_ERROR_REPORT_SECRET"]);
  });

  test("both automations point at the error workflow", () => {
    const errorId = workflow("error-handler.json").id;
    expect(workflow("request-notification.json").settings.errorWorkflow).toBe(errorId);
    expect(workflow("overdue-reminders.json").settings.errorWorkflow).toBe(errorId);
  });
});

describe("Request notification workflow", () => {
  const file = "request-notification.json";
  const payload = {
    eventId: "evt-1",
    event: "request.approved",
    loan: { id: "loan1", toolName: "Cordless drill", startDate: "2026-12-10", endDate: "2026-12-12" },
    recipient: { id: "user1", firstName: "Bob" },
  };

  async function verify(opts: {
    rawBody?: string;
    secret?: string;
    timestamp?: number;
    signedBody?: string;
    staticData?: Data;
    headers?: Record<string, string>;
  }) {
    const rawBody = opts.rawBody ?? JSON.stringify(payload);
    const timestamp = opts.timestamp ?? Math.floor(Date.now() / 1000);
    // Signed by the same function Convex uses to send the webhook.
    const signature = await signOutbound(opts.secret ?? WEBHOOK_SECRET, timestamp, opts.signedBody ?? rawBody);
    const headers = opts.headers ?? {
      "x-lendloop-timestamp": String(timestamp),
      "x-lendloop-signature": signature,
    };
    const [out] = await runNode(file, "Verify signature", {
      items: [{ json: { headers } }],
      env: N8N_ENV,
      rawBody,
      staticData: opts.staticData,
    });
    return out.json;
  }

  test("accepts a webhook signed by Convex", async () => {
    expect(await verify({})).toEqual({ outcome: "deliver", ...payload });
  });

  test("rejects a wrong secret, a tampered body, a stale timestamp and missing headers", async () => {
    expect(await verify({ secret: "wrong" })).toEqual({ outcome: "reject", reason: "bad_signature" });
    expect(await verify({ signedBody: JSON.stringify({ ...payload, event: "request.declined" }) })).toEqual({
      outcome: "reject",
      reason: "bad_signature",
    });
    expect(await verify({ timestamp: Math.floor(Date.now() / 1000) - 301 })).toEqual({
      outcome: "reject",
      reason: "stale",
    });
    expect(await verify({ headers: {} })).toEqual({ outcome: "reject", reason: "missing_headers" });
  });

  test("fails loudly (error workflow) when its secret is missing", async () => {
    await expect(
      runNode(file, "Verify signature", { items: [{ json: { headers: {} } }], env: {} }),
    ).rejects.toThrow(/LENDLOOP_WEBHOOK_SECRET is not set/);
  });

  test("a replayed or retried event is acknowledged but not delivered twice", async () => {
    const staticData = {};
    const first = await verify({ staticData });
    expect(first.outcome).toBe("deliver");

    // Until the notification is actually sent, a retry may still deliver.
    expect((await verify({ staticData })).outcome).toBe("deliver");

    const [sent] = await runNode(file, "Send notification (mock)", { items: [{ json: first }], staticData });
    expect(sent.json).toMatchObject({
      channel: "mock",
      to: "user1",
      message: "Hi Bob, your request for the Cordless drill (2026-12-10 to 2026-12-12) was approved.",
    });
    expect(await verify({ staticData })).toEqual({ outcome: "duplicate", eventId: "evt-1" });
  });

  // Changed on review. This test used to assert that ids were forgotten after
  // ten minutes, which was the bug: Convex keeps retrying one event for over
  // forty minutes, so a late retry of an already handled event notified twice.
  test("still recognises a handled event at the very end of Convex's retry span", async () => {
    const staticData: Data = { seen: { "evt-1": Date.now() - 60 * 60_000 } };
    expect(await verify({ staticData })).toEqual({ outcome: "duplicate", eventId: "evt-1" });
  });

  test("forgets handled event ids after 24 hours", async () => {
    const hour = 60 * 60_000;
    const staticData: Data = { seen: { old: Date.now() - 25 * hour, recent: Date.now() - 23 * hour } };
    await verify({ staticData });
    expect(Object.keys(staticData.seen)).toEqual(["recent"]);
  });

  test("has a message for every event Convex can send", async () => {
    const { LOAN_EVENTS } = await import("../convex/lib/constants");
    for (const event of LOAN_EVENTS) {
      const [out] = await runNode(file, "Send notification (mock)", {
        items: [{ json: { ...payload, event } }],
        staticData: {},
      });
      expect(out.json.message).toMatch(/^Hi Bob, /);
    }
    await expect(
      runNode(file, "Send notification (mock)", { items: [{ json: { ...payload, event: "nope" } }], staticData: {} }),
    ).rejects.toThrow(/Unknown loan event/);
  });

  test("routes deliver / duplicate / everything else to 200 / 200 / 401", () => {
    const wf = workflow(file);
    const [deliver, duplicate, reject] = wf.connections["Route by outcome"].main;
    expect(deliver[0].node).toBe("Send notification (mock)");
    expect(duplicate[0].node).toBe("Respond 200 duplicate");
    expect(reject[0].node).toBe("Respond 401");
    const code = (name: string) =>
      wf.nodes.find((n: { name: string }) => n.name === name).parameters.options.responseCode;
    expect(code("Respond 401")).toBe(401);
    expect(code("Respond 200 delivered")).toBe(200);
  });
});

describe("Overdue reminders workflow, run against Convex", () => {
  const file = "overdue-reminders.json";

  async function overdueLoan() {
    const t = setup();
    const alice = await signIn(t, "Alice");
    const bob = await signIn(t, "Bob");
    const toolId = await alice.as.mutation(api.tools.create, toolInput);
    const loanId = await bob.as.mutation(api.loans.request, { toolId, startDate: isoDay(0), endDate: isoDay(1) });
    await alice.as.mutation(api.loans.decide, { loanId, decision: "approved" });
    await drainScheduled(t);
    vi.setSystemTime(Date.now() + 3 * 86_400_000);
    return { t, alice, bob, loanId };
  }

  async function runWorkflow(t: TestConvex, http: HttpHandler = convexHttp(t)) {
    const loans = await runNode(file, "Fetch overdue loans (signed)", { env: N8N_ENV, http });
    const reminders = await runNode(file, "Send reminder (mock)", { items: loans });
    const written = await runNode(file, "Write reminder status back (signed)", { items: reminders, env: N8N_ENV, http });
    return { loans, reminders, written };
  }

  const reminderCount = (t: TestConvex) =>
    t.run(async (ctx) => (await ctx.db.query("automationEvents").collect()).filter((e) => e.kind === "reminder").length);

  test("fetches, reminds and writes back; Convex accepts every signature", async () => {
    const { t, bob, loanId } = await overdueLoan();
    const { loans, reminders, written } = await runWorkflow(t);

    expect(loans).toHaveLength(1);
    expect(reminders[0].json).toMatchObject({
      loanId,
      reminderDate: isoDay(0),
      status: "sent",
      to: bob.userId,
      message: `Hi Bob, the Cordless drill was due back on ${isoDay(-2)} (2 days ago). Please return it to your neighbour.`,
    });
    expect(written.map((i) => i.json)).toEqual([{ loanId, result: "recorded" }]);
    expect(await reminderCount(t)).toBe(1);
    expect((await bob.as.query(api.loans.mine, {}))[0].activity[0]).toMatchObject({ kind: "reminder", status: "sent" });
  });

  test("running the workflow again the same day sends and records nothing", async () => {
    const { t } = await overdueLoan();
    await runWorkflow(t);
    const second = await runWorkflow(t);
    expect(second.loans).toEqual([]);
    expect(second.written).toEqual([]);
    expect(await reminderCount(t)).toBe(1);
  });

  test("a lost response is retried with a new nonce and still records once", async () => {
    const { t, loanId } = await overdueLoan();
    const real = convexHttp(t);
    const log: HttpRequest[] = [];
    let dropped = false;
    const flaky: HttpHandler = async (request) => {
      log.push(request);
      const response = await real(request);
      if (request.method === "POST" && !dropped) {
        dropped = true; // Convex wrote the reminder, but n8n never hears back.
        throw new Error("socket hang up");
      }
      return response;
    };

    const { written } = await settle(runWorkflow(t, flaky));

    const posts = log.filter((r) => r.method === "POST");
    expect(posts).toHaveLength(2);
    expect(posts[0].headers["x-lendloop-nonce"]).not.toBe(posts[1].headers["x-lendloop-nonce"]);
    expect(written.map((i) => i.json)).toEqual([{ loanId, result: "duplicate" }]);
    expect(await reminderCount(t)).toBe(1);
  });

  test("retries 5xx three times, then fails the execution", async () => {
    let calls = 0;
    const down: HttpHandler = async () => {
      calls++;
      return { statusCode: 503, body: "" };
    };
    await expect(
      settle(runNode(file, "Fetch overdue loans (signed)", { env: N8N_ENV, http: down })),
    ).rejects.toThrow("GET /automation/overdue-loans failed: Convex responded with HTTP 503");
    expect(calls).toBe(3);
  });

  test("does not retry a 401, and fails the execution", async () => {
    const { t } = await overdueLoan();
    const log: HttpRequest[] = [];
    await expect(
      runNode(file, "Fetch overdue loans (signed)", {
        env: { ...N8N_ENV, LENDLOOP_AUTOMATION_SECRET: "wrong-secret" },
        http: convexHttp(t, log),
      }),
    ).rejects.toThrow(/HTTP 401/);
    expect(log).toHaveLength(1);
  });

  test("write-back attempts every loan before failing, so one bad loan cannot hide the rest", async () => {
    const { t, loanId } = await overdueLoan();
    const items = [
      { json: { loanId: "missing-loan", reminderDate: isoDay(0), status: "sent" } },
      { json: { loanId, reminderDate: isoDay(0), status: "sent" } },
    ];
    await expect(
      runNode(file, "Write reminder status back (signed)", { items, env: N8N_ENV, http: convexHttp(t) }),
    ).rejects.toThrow(/failed for 1 loan\(s\): missing-loan/);
    expect(await reminderCount(t)).toBe(1);
  });

  test("refuses to run without its configuration", async () => {
    await expect(runNode(file, "Fetch overdue loans (signed)", { env: {} })).rejects.toThrow(/is not set for n8n/);
  });
});

describe("Error handler workflow, run against Convex", () => {
  test("reports a failed execution once, with the message and no payload data", async () => {
    const t = setup();
    const failure = {
      json: {
        execution: {
          id: "912",
          lastNodeExecuted: "Write reminder status back (signed)",
          error: { message: "Reminder write-back failed for 1 loan(s)" },
          url: "http://localhost:5678/execution/912",
        },
        workflow: { id: "LendLoopOverdue001", name: "LendLoop: Overdue reminders" },
      },
    };
    const log: HttpRequest[] = [];
    const run = () =>
      runNode("error-handler.json", "Report failure to Convex (signed)", {
        items: [failure],
        env: N8N_ENV,
        http: convexHttp(t, log),
      });

    expect((await run())[0].json.result).toBe("recorded");
    expect((await run())[0].json.result).toBe("duplicate");
    expect(JSON.parse(log[0].body!)).toEqual({
      executionId: "912",
      workflowName: "LendLoop: Overdue reminders",
      nodeName: "Write reminder status back (signed)",
      message: "Reminder write-back failed for 1 loan(s)",
    });
    const rows = await t.run((ctx) => ctx.db.query("automationErrors").collect());
    expect(rows).toHaveLength(1);
  });
});
