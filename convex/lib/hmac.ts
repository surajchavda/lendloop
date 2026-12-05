// HMAC-SHA256 signing shared by both integration directions.
// Uses Web Crypto so it runs unchanged in the Convex runtime and in tests.
//
//   Convex -> n8n : signature over  `${timestamp}.${rawBody}`
//   n8n -> Convex : signature over  `${timestamp}.${nonce}.${METHOD}.${path}.${rawBody}`
//
// The n8n Code nodes implement the same two canonical strings with Node's
// crypto module; test/n8n-workflows.test.ts proves both sides agree.

const encoder = new TextEncoder();

export const MAX_SKEW_SECONDS = 300;
export const SIGNATURE_PREFIX = "sha256=";
export const HEADER_TIMESTAMP = "x-lendloop-timestamp";
export const HEADER_SIGNATURE = "x-lendloop-signature";
export const HEADER_NONCE = "x-lendloop-nonce";
export const HEADER_EVENT_ID = "x-lendloop-event-id";

const NONCE_FORMAT = /^[A-Za-z0-9_-]{16,64}$/;

export async function hmacSha256Hex(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign("HMAC", key, encoder.encode(message));
  return Array.from(new Uint8Array(signature), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Compares without returning early, so timing does not reveal the match length. */
export function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export function outboundCanonical(timestamp: number, body: string): string {
  return `${timestamp}.${body}`;
}

export function inboundCanonical(parts: {
  timestamp: number;
  nonce: string;
  method: string;
  path: string;
  body: string;
}): string {
  return [parts.timestamp, parts.nonce, parts.method.toUpperCase(), parts.path, parts.body].join(".");
}

export async function signOutbound(secret: string, timestamp: number, body: string) {
  return SIGNATURE_PREFIX + (await hmacSha256Hex(secret, outboundCanonical(timestamp, body)));
}

export type InboundVerification =
  | { ok: true; nonce: string; timestamp: number }
  | { ok: false; reason: "missing_headers" | "bad_format" | "stale" | "bad_signature" };

/**
 * Checks headers, freshness and signature of a request from n8n.
 * Nonce uniqueness (replay protection) is checked separately in a mutation,
 * because only a transaction can make "seen before?" race-free.
 */
export async function verifyInbound(args: {
  secret: string;
  method: string;
  path: string;
  body: string;
  headers: Headers;
  nowMs?: number;
}): Promise<InboundVerification> {
  const rawTimestamp = args.headers.get(HEADER_TIMESTAMP);
  const nonce = args.headers.get(HEADER_NONCE);
  const signature = args.headers.get(HEADER_SIGNATURE);
  if (!rawTimestamp || !nonce || !signature) return { ok: false, reason: "missing_headers" };
  if (!/^\d{1,12}$/.test(rawTimestamp) || !NONCE_FORMAT.test(nonce)) {
    return { ok: false, reason: "bad_format" };
  }
  const timestamp = Number(rawTimestamp);
  const nowSeconds = Math.floor((args.nowMs ?? Date.now()) / 1000);
  if (Math.abs(nowSeconds - timestamp) > MAX_SKEW_SECONDS) return { ok: false, reason: "stale" };

  const expected =
    SIGNATURE_PREFIX +
    (await hmacSha256Hex(
      args.secret,
      inboundCanonical({ timestamp, nonce, method: args.method, path: args.path, body: args.body }),
    ));
  if (!timingSafeEqual(expected, signature)) return { ok: false, reason: "bad_signature" };
  return { ok: true, nonce, timestamp };
}
