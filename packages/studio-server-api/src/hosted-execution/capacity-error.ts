/** Admission rejection, before dispatch. Safe to retry with fresh authorization. */
export class HostedExecutionCapacityError extends Error {
  readonly status = 503;
  readonly code = 'hosted_execution_capacity_exceeded';
  readonly retryAfterSeconds = 1;
  constructor() {
    super('Workflow execution capacity is temporarily full. Retry later.');
    this.name = 'HostedExecutionCapacityError';
  }
}
