/** True only when there is nothing waiting, stuck or failed to report. */
export function allDelivered(health: {
  pendingDeliveries: number;
  stuckDeliveries: number;
  failedDeliveries: unknown[];
  workflowErrors: unknown[];
}): boolean {
  return (
    health.pendingDeliveries === 0 &&
    health.stuckDeliveries === 0 &&
    health.failedDeliveries.length === 0 &&
    health.workflowErrors.length === 0
  );
}
