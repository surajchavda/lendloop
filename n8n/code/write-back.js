// Records each reminder in Convex. Convex keys the record on (loan, day), so
// running this twice, or retrying after a lost response, changes nothing.
// Every loan is attempted; if any write failed the node then throws, which
// fails the execution and triggers the error workflow.
// The reminder workflow's own secret: reads overdue loans, records reminders.
const signingSecret = $env.LENDLOOP_AUTOMATION_SECRET;
// @include _signed-request.js

const results = [];
const failures = [];
for (const { json: reminder } of $input.all()) {
  try {
    const outcome = await signedRequest('POST', '/automation/reminders', {
      loanId: reminder.loanId,
      reminderDate: reminder.reminderDate,
      status: reminder.status,
    });
    results.push({ json: { loanId: reminder.loanId, result: outcome.result } });
  } catch (error) {
    failures.push(`${reminder.loanId}: ${error.message}`);
  }
}
if (failures.length > 0) {
  throw new Error(`Reminder write-back failed for ${failures.length} loan(s): ${failures.join('; ')}`);
}
return results;
