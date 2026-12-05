/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { vi } from "vitest";
import { api } from "../convex/_generated/api";
import schema from "../convex/schema";
import { hmacSha256Hex, inboundCanonical } from "../convex/lib/hmac";

const modules = import.meta.glob("../convex/**/*.*s");

export const AUTOMATION_SECRET = "test-automation-secret";
export const ERROR_REPORT_SECRET = "test-error-secret";
export const WEBHOOK_SECRET = "test-webhook-secret";
export const WEBHOOK_URL = "http://n8n.test/webhook/lendloop/loan-events";

export function setup() {
  return convexTest(schema, modules);
}
export type TestConvex = ReturnType<typeof setup>;

/** Signs in a member and creates their user row, like the app does on load. */
export async function signIn(t: TestConvex, name: string) {
  const subject = `user_${name.toLowerCase()}`;
  const as = t.withIdentity({
    name: `${name} Example`,
    subject,
    issuer: "https://clerk.test",
    tokenIdentifier: `https://clerk.test|${subject}`,
  });
  const userId = await as.mutation(api.users.ensure, {});
  return { as, userId, subject };
}

export const toolInput = {
  name: "Cordless drill",
  category: "power_tools" as const,
  condition: "good" as const,
  description: "18V, two batteries.",
};

/** Runs everything mutations scheduled (webhook deliveries and their retries). */
export async function drainScheduled(t: TestConvex) {
  await t.finishAllScheduledFunctions(vi.runAllTimers);
}

export function isoDay(offsetDays: number, from: number = Date.now()): string {
  return new Date(from + offsetDays * 86_400_000).toISOString().slice(0, 10);
}

let nonceCounter = 0;
export function freshNonce(): string {
  return `nonce-${String(++nonceCounter).padStart(12, "0")}-test`;
}

/** Builds a request exactly as the n8n Code nodes sign it. */
export async function signedInit(
  method: "GET" | "POST",
  path: string,
  payload?: unknown,
  overrides: { secret?: string; timestamp?: number; nonce?: string } = {},
): Promise<RequestInit> {
  const body = payload === undefined ? "" : JSON.stringify(payload);
  const timestamp = overrides.timestamp ?? Math.floor(Date.now() / 1000);
  const nonce = overrides.nonce ?? freshNonce();
  const signature =
    "sha256=" +
    (await hmacSha256Hex(
      // Each endpoint has its own secret, as each n8n workflow does.
      overrides.secret ?? (path === "/automation/errors" ? ERROR_REPORT_SECRET : AUTOMATION_SECRET),
      inboundCanonical({ timestamp, nonce, method, path, body }),
    ));
  return {
    method,
    headers: {
      "content-type": "application/json",
      "x-lendloop-timestamp": String(timestamp),
      "x-lendloop-nonce": nonce,
      "x-lendloop-signature": signature,
    },
    body: method === "GET" ? undefined : body,
  };
}
