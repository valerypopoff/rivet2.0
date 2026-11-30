import type { HostedExecutionRuntime } from './runtime.js';

// Keep the serving registration independent of runtime construction and its
// storage dependencies. A draining owner stays installed: never fall back to
// direct execution after accepting work through the isolated runtime.
let servingRuntime: HostedExecutionRuntime | undefined;
export function installHostedExecutionRuntime(runtime: HostedExecutionRuntime): void {
  if (servingRuntime && servingRuntime !== runtime) throw new Error('Hosted execution already has a serving owner.');
  servingRuntime = runtime;
}
export function getServingHostedExecutionRuntime(): HostedExecutionRuntime | undefined {
  return servingRuntime;
}
