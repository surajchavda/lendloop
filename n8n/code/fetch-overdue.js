// Asks Convex which loans are overdue and have not been reminded today.
// One output item per loan; no items means nothing to do.
// The reminder workflow's own secret: reads overdue loans, records reminders.
const signingSecret = $env.LENDLOOP_AUTOMATION_SECRET;
// @include _signed-request.js

const { asOf, loans } = await signedRequest('GET', '/automation/overdue-loans');
return loans.map((loan) => ({ json: { ...loan, asOf } }));
