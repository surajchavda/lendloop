// --- signed request to Convex (shared snippet, see n8n/code/_signed-request.js) ---
// Signs  `${timestamp}.${nonce}.${METHOD}.${path}.${body}`  with HMAC-SHA256,
// using `signingSecret`, which the node declares just above this snippet. Each
// workflow has its own secret, and Convex lets that secret reach only the
// endpoints the workflow needs.
// Every attempt gets a fresh timestamp and nonce, because Convex rejects a
// repeated nonce as a replay. That is why retries live here and not in the
// node's "Retry On Fail" setting, which would resend the identical request.
const crypto = require('crypto');
const helpers = this.helpers;
const convexUrl = String($env.LENDLOOP_CONVEX_SITE_URL || '').replace(/\/+$/, '');
if (!convexUrl || !signingSecret) {
  throw new Error('LENDLOOP_CONVEX_SITE_URL or this workflow\'s signing secret is not set for n8n');
}
const MAX_ATTEMPTS = 3;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function signedRequest(method, path, payload) {
  const body = payload === undefined ? '' : JSON.stringify(payload);
  let lastError = 'no attempt made';
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    const timestamp = Math.floor(Date.now() / 1000);
    const nonce = crypto.randomBytes(16).toString('hex');
    const signature =
      'sha256=' +
      crypto
        .createHmac('sha256', signingSecret)
        .update([timestamp, nonce, method, path, body].join('.'))
        .digest('hex');
    let retryable = true;
    try {
      const response = await helpers.httpRequest({
        method,
        url: convexUrl + path,
        headers: {
          'content-type': 'application/json',
          'x-lendloop-timestamp': String(timestamp),
          'x-lendloop-nonce': nonce,
          'x-lendloop-signature': signature,
        },
        body: body || undefined,
        json: false,
        returnFullResponse: true,
        ignoreHttpStatusErrors: true,
        timeout: 10000,
      });
      const status = response.statusCode;
      if (status >= 200 && status < 300) {
        return typeof response.body === 'string' ? JSON.parse(response.body) : response.body;
      }
      lastError = `Convex responded with HTTP ${status}`;
      // 4xx will not get better on its own (bad signature, bad input).
      retryable = status >= 500 || status === 408 || status === 429;
    } catch (error) {
      lastError = error.message || 'network error';
    }
    if (!retryable) break;
    if (attempt < MAX_ATTEMPTS) await sleep(1000 * 2 ** attempt);
  }
  throw new Error(`${method} ${path} failed: ${lastError}`);
}
// --- end signed request ---
