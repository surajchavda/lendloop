// Verifies a webhook from Convex before anything else looks at it.
//   signature = HMAC-SHA256(secret, `${timestamp}.${rawBody}`)
// Output: one item with `outcome` = deliver | duplicate | reject.
const crypto = require('crypto');
const MAX_SKEW_SECONDS = 300;
// Handled event ids are remembered for 24 hours. Convex retries one event for
// about 45 minutes (longer if the sweeper has to rescue it), so the memory
// must outlast that or a late retry would notify a second time.
const SEEN_TTL_MS = 24 * 60 * 60 * 1000;

const secret = $env.LENDLOOP_WEBHOOK_SECRET;
if (!secret) throw new Error('LENDLOOP_WEBHOOK_SECRET is not set for n8n');

const reject = (reason) => [{ json: { outcome: 'reject', reason } }];

const headers = $input.first().json.headers || {};
const timestamp = String(headers['x-lendloop-timestamp'] || '');
const signature = String(headers['x-lendloop-signature'] || '');
if (!/^\d{1,12}$/.test(timestamp) || !signature) return reject('missing_headers');

const ageSeconds = Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp));
if (ageSeconds > MAX_SKEW_SECONDS) return reject('stale');

// The exact bytes that were signed. Never re-serialise the parsed JSON.
const rawBody = (await this.helpers.getBinaryDataBuffer(0, 'data')).toString('utf8');
const expected =
  'sha256=' + crypto.createHmac('sha256', secret).update(`${timestamp}.${rawBody}`).digest('hex');
const a = Buffer.from(expected);
const b = Buffer.from(signature);
if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return reject('bad_signature');

const body = JSON.parse(rawBody);
if (!body || typeof body.eventId !== 'string') return reject('bad_body');

// Replay and retry protection: an event id we already handled is acknowledged
// but not delivered again.
const store = $getWorkflowStaticData('global');
store.seen = store.seen || {};
const now = Date.now();
for (const [eventId, seenAt] of Object.entries(store.seen)) {
  if (now - seenAt > SEEN_TTL_MS) delete store.seen[eventId];
}
if (store.seen[body.eventId]) {
  return [{ json: { outcome: 'duplicate', eventId: body.eventId } }];
}

return [
  {
    json: {
      outcome: 'deliver',
      eventId: body.eventId,
      event: body.event,
      loan: body.loan,
      recipient: body.recipient,
    },
  },
];
