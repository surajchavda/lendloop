// Mock notification channel: the message is the node's output, which n8n keeps
// in the execution log. Swap this node for Email/Slack to send for real.
// Uses only what Convex sent: first name, tool name and dates.
const { eventId, event, loan, recipient } = $input.first().json;

const dates = `${loan.startDate} to ${loan.endDate}`;
const templates = {
  'request.created': `A neighbour asked to borrow your ${loan.toolName} (${dates}). Open LendLoop to approve or decline.`,
  'request.approved': `Your request for the ${loan.toolName} (${dates}) was approved.`,
  'request.declined': `Your request for the ${loan.toolName} (${dates}) was declined.`,
  'request.cancelled': `The request for your ${loan.toolName} (${dates}) was cancelled by the borrower.`,
  'loan.returned': `Thanks for returning the ${loan.toolName}. The lender has confirmed it is back.`,
  'listing.removed': `The ${loan.toolName} is no longer listed, so your request (${dates}) was cancelled.`,
};
const text = templates[event];
if (!text) throw new Error(`Unknown loan event: ${event}`);

const message = `Hi ${recipient.firstName}, ${text.charAt(0).toLowerCase()}${text.slice(1)}`;
console.log(`[LendLoop mock notification] to=${recipient.id} event=${event}`);

// Mark the event as handled only now, after the send. If sending had thrown,
// Convex's retry must be allowed to try again.
const store = $getWorkflowStaticData('global');
store.seen = store.seen || {};
store.seen[eventId] = Date.now();

return [
  {
    json: {
      channel: 'mock',
      to: recipient.id,
      event,
      message,
      eventId,
      sentAt: new Date().toISOString(),
    },
  },
];
