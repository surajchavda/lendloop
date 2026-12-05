// Runs when any LendLoop workflow fails. Reports the failure to Convex so it
// shows on the admin page, keyed on the execution id (idempotent).
// Sends the error message only, never the data the failed run was handling.
// If this report itself fails, the failed execution is still listed in n8n.
// The error handler's own secret: it can file an error report and nothing else.
const signingSecret = $env.LENDLOOP_ERROR_REPORT_SECRET;
// @include _signed-request.js

const failure = $input.first().json;
const report = {
  executionId: String((failure.execution && failure.execution.id) || `no-execution-${Date.now()}`),
  workflowName: String((failure.workflow && failure.workflow.name) || 'Unknown workflow'),
  nodeName: failure.execution && failure.execution.lastNodeExecuted,
  message: String(
    (failure.execution && failure.execution.error && failure.execution.error.message) ||
      (failure.trigger && failure.trigger.error && failure.trigger.error.message) ||
      'Unknown error',
  ).slice(0, 500),
};
console.error(`[LendLoop workflow failure] ${report.workflowName}: ${report.message}`);

const outcome = await signedRequest('POST', '/automation/errors', report);
return [{ json: { ...report, result: outcome.result } }];
