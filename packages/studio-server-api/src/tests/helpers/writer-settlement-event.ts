import assert from 'node:assert/strict';
import type { RootRunCompletion } from '@valerypopoff/rivet2-node';
import { createServerWorkflowEventService } from '../../workflow-events/runtime.js';
import { PostgresRivetWebAppRunCoordinator } from '../../web-app-action-coordinator.js';

const drainCoordinator = PostgresRivetWebAppRunCoordinator.prototype.drainAcceptedWork;
PostgresRivetWebAppRunCoordinator.prototype.drainAcceptedWork = async function () {
  await drainCoordinator.call(this);
  process.send?.({ kind: 'writer-coordinator-drained' });
};

// Test-only preload: seed the real process-local completion queue without
// replacing the API's retirement callback or adding a product test endpoint.
process.once('message', async (message: unknown) => {
  try {
    const input = message as { kind?: string; runId?: string };
    assert.equal(input.kind, 'seed-writer-event');
    assert.match(input.runId ?? '', /^[a-f0-9-]{36}$/);
    const runId = input.runId!;
    const projectId = 'writer-process-fixture';
    const service = createServerWorkflowEventService('writer-process-fixture', {}, true);
    const result = await service.append(
      {
        operationId: JSON.stringify([runId, 'graph', 'event', 0]),
        eventName: 'writer-settlement',
        payload: '{}',
        metadata: {
          rootRunId: runId,
          rootProjectId: projectId,
          projectId,
          graphRunId: 'graph',
          processId: 'event',
          splitIndex: 0,
          graphId: 'graph',
          nodeId: 'event',
          projectName: 'Writer fixture',
          graphName: 'Writer fixture',
          nodeName: 'Event',
        },
      },
      3000,
    );
    assert.equal(result.error, null);
    assert.ok(service.complete);
    service.complete({
      execution: { rootRunId: runId, projectId, graphRunId: 'graph', graphId: 'graph' },
      status: 'succeeded',
      durationMs: 1,
    } as RootRunCompletion);
    process.send?.({ kind: 'writer-event-queued', runId });
  } catch (error) {
    process.send?.({ kind: 'writer-event-failed', error: error instanceof Error ? error.message : 'Unknown error' });
  }
});
process.channel?.unref();
