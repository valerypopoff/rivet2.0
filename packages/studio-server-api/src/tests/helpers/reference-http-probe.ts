import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { WorkflowProjectReferencesResponse } from '@valerypopoff/rivet-studio-server-shared/workflow-types.js';
import { createApiApp } from '../../app.js';
import { getExpectedProxyAuthToken } from '../../auth.js';
import { ManagedWorkflowBackend } from '../../routes/workflows/managed/backend.js';
import { createManagedWorkflowOperations } from '../../routes/workflows/managed/operations.js';
import { disposeWorkflowStorage } from '../../routes/workflows/storage-backend.js';
import { getWorkflowStorageServices } from '../../routes/workflows/storage-composition.js';
import { getManagedWorkflowStorageConfig } from '../../routes/workflows/storage-config.js';
import { listenTestServer } from './http-server-harness.js';
import { withMemoryAppSettings } from './memory-app-settings.js';

const port = Number(process.argv[2]);
assert.ok(Number.isInteger(port) && port > 0 && port <= 65535);

async function checkReferenceRoutes() {
  // The SQL fixture has no object storage. Count attempted reads even if a caller swallows the error.
  let blobReads = 0;
  const unexpectedRead = async () => {
    blobReads++;
    throw new Error('Reference checks must use indexed summaries');
  };
  const services = getWorkflowStorageServices();
  services.dependencies.createManaged = () =>
    new ManagedWorkflowBackend(
      getManagedWorkflowStorageConfig(),
      {
        getText: unexpectedRead,
        getBytes: unexpectedRead,
        putText: async () => assert.fail('Unexpected artifact write'),
        delete: async () => assert.fail('Unexpected artifact deletion'),
      },
      { createOperations: createManagedWorkflowOperations },
    );
  const server = await listenTestServer(createServer(createApiApp('control')));
  try {
    const url = server.baseUrl + '/api/workflows/projects/references';
    const headers = { 'x-rivet-proxy-auth': getExpectedProxyAuthToken(), 'content-type': 'application/json' };
    const get = (projectId: string) =>
      fetch(url + '?relativePath=target.rivet-project&projectId=' + projectId, { headers });
    const post = (projectId: string) =>
      fetch(url, { method: 'POST', headers, body: JSON.stringify({ projectId, graphIds: ['main'] }) });

    // The first request includes storage acquisition. The OS and database caches are already warm.
    async function measureGraphLookup() {
      const start = performance.now();
      const response = await post('target');
      const result = (await response.json()) as WorkflowProjectReferencesResponse;
      const elapsed = performance.now() - start;
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('cache-control'), 'private, no-store');
      assert.equal(result.complete, true);
      assert.equal(result.checkedProjects, 321);
      assert.equal(result.graphReferences?.length, 6);
      return elapsed;
    }
    const coldProcessFirstRequestMs = Math.round(await measureGraphLookup());
    const times: number[] = [];
    for (let i = 0; i < 100; i++) times.push(await measureGraphLookup());

    const response = await get('target');
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'private, no-store');
    const project = (await response.json()) as WorkflowProjectReferencesResponse;
    assert.equal(project.references[0]?.projectId, 'caller');
    assert.equal(project.graphReferences, undefined);
    async function checkStatus(error: Response, status: number) {
      await error.arrayBuffer();
      assert.equal(error.status, status);
    }
    await checkStatus(await get('wrong'), 409);
    await checkStatus(await post('absent'), 404);

    times.sort((a, b) => a - b);
    const p95Ms = Math.round(times[94]!);
    const p99Ms = Math.round(times[98]!);
    console.log(
      JSON.stringify({
        projects: 322,
        archivedRevisions: 10000,
        unrelatedCallsPerProject: 200,
        samples: times.length,
        coldProcessFirstRequestMs,
        databaseCache: 'warm',
        p95Ms,
        p99Ms,
        maxMs: Math.round(times[99]!),
        blobReadsDuringLookup: blobReads,
      }),
    );
    assert.equal(blobReads, 0);
    assert.ok(coldProcessFirstRequestMs <= 2000 && p95Ms <= 2000 && p99Ms <= 5000, 'Local reference HTTP latency');
  } finally {
    await server.close();
    await disposeWorkflowStorage();
  }
}

await withMemoryAppSettings(checkReferenceRoutes, {
  databaseConnectionString: `postgres://postgres@127.0.0.1:${port}/postgres`,
});
