import { describe, expect, test } from "vitest";
import {
  hmacSha256Hex,
  inboundCanonical,
  outboundCanonical,
  signOutbound,
  timingSafeEqual,
  verifyInbound,
} from "../convex/lib/hmac";

describe("hmacSha256Hex", () => {
  test("matches the RFC 4231 test vector (case 2)", async () => {
    expect(await hmacSha256Hex("Jefe", "what do ya want for nothing?")).toBe(
      "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843",
    );
  });

  test("changes with the secret and with the message", async () => {
    const base = await hmacSha256Hex("secret", "message");
    expect(await hmacSha256Hex("secret2", "message")).not.toBe(base);
    expect(await hmacSha256Hex("secret", "message2")).not.toBe(base);
  });
});

describe("timingSafeEqual", () => {
  test("compares strings", () => {
    expect(timingSafeEqual("abc", "abc")).toBe(true);
    expect(timingSafeEqual("abc", "abd")).toBe(false);
    expect(timingSafeEqual("abc", "abcd")).toBe(false);
  });
});

describe("canonical strings", () => {
  test("bind every signed part", () => {
    expect(outboundCanonical(1700000000, '{"a":1}')).toBe('1700000000.{"a":1}');
    expect(
      inboundCanonical({ timestamp: 1700000000, nonce: "n", method: "post", path: "/p", body: "b" }),
    ).toBe("1700000000.n.POST./p.b");
  });

  test("outbound signature has the sha256= prefix", async () => {
    expect(await signOutbound("s", 1, "b")).toMatch(/^sha256=[0-9a-f]{64}$/);
  });
});

describe("verifyInbound", () => {
  const nowMs = 1_700_000_000_000;
  const base = { secret: "s3cret", method: "POST", path: "/automation/reminders", body: '{"x":1}' };

  async function headersFor(overrides: Partial<{ timestamp: number; nonce: string; secret: string }> = {}) {
    const timestamp = overrides.timestamp ?? nowMs / 1000;
    const nonce = overrides.nonce ?? "abcdefghijklmnop";
    const signature =
      "sha256=" +
      (await hmacSha256Hex(overrides.secret ?? base.secret, inboundCanonical({ ...base, timestamp, nonce })));
    return new Headers({
      "x-lendloop-timestamp": String(timestamp),
      "x-lendloop-nonce": nonce,
      "x-lendloop-signature": signature,
    });
  }

  test("accepts a valid request", async () => {
    expect(await verifyInbound({ ...base, headers: await headersFor(), nowMs })).toEqual({
      ok: true,
      nonce: "abcdefghijklmnop",
      timestamp: nowMs / 1000,
    });
  });

  test("rejects missing headers, bad signatures and stale timestamps", async () => {
    expect(await verifyInbound({ ...base, headers: new Headers(), nowMs })).toEqual({ ok: false, reason: "missing_headers" });
    expect(await verifyInbound({ ...base, headers: await headersFor({ secret: "other" }), nowMs })).toEqual({
      ok: false,
      reason: "bad_signature",
    });
    expect(await verifyInbound({ ...base, body: '{"x":2}', headers: await headersFor(), nowMs })).toEqual({
      ok: false,
      reason: "bad_signature",
    });
    expect(await verifyInbound({ ...base, method: "GET", headers: await headersFor(), nowMs })).toEqual({
      ok: false,
      reason: "bad_signature",
    });
    expect(
      await verifyInbound({ ...base, headers: await headersFor({ timestamp: nowMs / 1000 - 301 }), nowMs }),
    ).toEqual({ ok: false, reason: "stale" });
    expect(await verifyInbound({ ...base, headers: await headersFor({ nonce: "has spaces in it!!" }), nowMs })).toEqual({
      ok: false,
      reason: "bad_format",
    });
  });
});
