import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import http from 'node:http';
import express from 'express';
import { createDeferred } from './helpers/managed-backend-harness.js';
import { listenTestServer } from './helpers/http-server-harness.js';
import { listIncomingProjectReferences } from '../routes/workflows/project-references.js';
import { REFERENCE_QUERY_TIMEOUT_MS } from '../routes/workflows/managed/reference-query.js';
import { getWorkflowRecordingReader, listWorkflowRecordingRunsPage } from '../routes/workflows/recording-storage.js';
import type {
  ProjectReferenceQuery,
  WorkflowRecordingPageQuery,
  WorkflowRepositories,
} from '../routes/workflows/data-backend.js';
import { registerWorkflowPublishedVersionHttpRoutes } from '../routes/workflows/publication-http.js';
import { executeWorkflowPublicationCommand } from '../routes/workflows/publication-storage.js';
import { saveHostedProject } from '../routes/workflows/project-storage.js';
import { disposeWorkflowStorageServices, getWorkflowStorageServices } from '../routes/workflows/storage-composition.js';
import type { ManagedWorkflowResources } from '../routes/workflows/storage-services.js';
import { createHttpError } from '../utils/httpError.js';
import { withMemoryAppSettings } from './helpers/memory-app-settings.js';

type StorageStubs = { [K in keyof WorkflowRepositories]?: Partial<Record<keyof WorkflowRepositories[K], unknown>> };

function useStorage(t: TestContext, open: () => Promise<StorageStubs>) {
  t.after(disposeWorkflowStorageServices);
  return t.mock.method(
    getWorkflowStorageServices(),
    'getManaged',
    async () => (await open()) as ManagedWorkflowResources,
  );
}

test('incoming references preserve partial results, HTTP failures and cancellation across initialization', async (t) => {
  await withMemoryAppSettings(async () => {
    const partial = { complete: false, incompleteReasons: ['missing-summary'], references: [] };
    const gate = createDeferred<void>();
    t.after(() => gate.resolve());
    const reads: ProjectReferenceQuery[] = [];
    const open = useStorage(t, async () => {
      await gate.promise;
      return {
        references: {
          async readIndexedProjectReferences(query: ProjectReferenceQuery) {
            const { expectedProjectId } = query;
            reads.push(query);
            if (expectedProjectId === 'changed') throw createHttpError(409, 'changed');
            if (expectedProjectId === 'failed') throw new Error('private driver details');
            return partial;
          },
        },
      };
    });
    const lookup = (id: string, signal = new AbortController().signal) =>
      listIncomingProjectReferences(undefined, id, signal, ['main']);
    const controller = new AbortController();
    const pending = lookup('cancelled', controller.signal);
    const graphIds = ['main'];
    const second = listIncomingProjectReferences(undefined, 'partial', new AbortController().signal, graphIds);
    graphIds[0] = 'changed-while-opening';
    const reason = new Error('disconnected');
    controller.abort(reason);
    await assert.rejects(pending, (error) => error === reason);
    // A caller may leave while its shared initialization is still pending.
    await assert.rejects(lookup('third'), { status: 503, message: /busy/ });
    assert.equal(open.mock.callCount(), 2);
    gate.resolve();
    assert.equal(await second, partial);
    assert.equal(reads.length, 1);
    assert.deepEqual(reads[0]!.graphIds, ['main']);
    await assert.rejects(lookup('changed'), { status: 409, message: 'changed' });
    await assert.rejects(lookup('failed'), {
      status: 503,
      message: 'Project references could not be checked. Refresh and try again.',
    });
    assert.equal(await lookup('partial'), partial);
  });
});

test('late storage initialization cannot restart an incoming reference check', async (t) => {
  await withMemoryAppSettings(async () => {
    let now = 0;
    t.mock.method(performance, 'now', () => now);
    const read = t.mock.fn();
    useStorage(t, async () => {
      now += REFERENCE_QUERY_TIMEOUT_MS;
      return { references: { readIndexedProjectReferences: read } };
    });
    await assert.rejects(listIncomingProjectReferences(undefined, 'project', new AbortController().signal), {
      status: 503,
      message: /timed out/,
    });
    assert.equal(read.mock.callCount(), 0);
  });
});

test('history routes preserve owner, revision and download format for legacy and frozen versions', async (t) => {
  await withMemoryAppSettings(async () => {
    const relativePath = 'test.rivet-project';
    const ownerId = 'project-id';
    const archive = Buffer.from([80, 75, 0, 255]);
    const preview = t.mock.fn(async (_path: string, version: string, _owner?: string) => ({
      rootArtifactId: 'revision-id',
      coverage: version === 'legacy' ? 'project-only' : 'frozen',
    }));
    const download = t.mock.fn(async (_path: string, version: string) =>
      version === 'legacy'
        ? { fileName: 'Draft.rivet-project', contents: 'version: 4\n' }
        : { fileName: "Caf\u00e9's (v1).zip", contents: archive },
    );
    useStorage(t, async () => ({
      publications: { readWorkflowHistoryPreview: preview, readWorkflowPublishedVersionDownload: download },
    }));
    const app = express();
    registerWorkflowPublishedVersionHttpRoutes(app, express.json());
    const server = await listenTestServer(http.createServer(app));
    t.after(server.close);
    const post = async (action: 'preview-tree' | 'download', versionId: string) => {
      const response = await fetch(server.baseUrl + '/projects/published-versions/' + action, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ relativePath, versionId, ownerId: action === 'preview-tree' ? ownerId : undefined }),
      });
      assert.equal(response.status, 200);
      return response;
    };
    for (const [version, coverage] of [
      ['legacy', 'project-only'],
      ['release', 'frozen'],
    ] as const) {
      const response = await post('preview-tree', version);
      assert.deepEqual(await response.json(), { rootArtifactId: 'revision-id', coverage });
      assert.deepEqual(preview.mock.calls.at(-1)?.arguments, [relativePath, version, ownerId]);
    }
    const yaml = await post('download', 'legacy');
    assert.equal(yaml.headers.get('content-type'), 'application/x-yaml; charset=utf-8');
    assert.equal(await yaml.text(), 'version: 4\n');
    const zip = await post('download', 'release');
    assert.deepEqual(
      download.mock.calls.map((call) => call.arguments),
      [
        [relativePath, 'legacy'],
        [relativePath, 'release'],
      ],
    );
    assert.equal(zip.headers.get('content-type'), 'application/zip');
    assert.equal(
      zip.headers.get('content-disposition'),
      "attachment; filename=\"Caf_'s (v1).zip\"; filename*=UTF-8''Caf%C3%A9%27s%20%28v1%29.zip",
    );
    assert.deepEqual(Buffer.from(await zip.arrayBuffer()), archive);
  });
});

test('save and publication capture reviewed inputs before waiting for storage, rejecting unknown commands first', async (t) => {
  await withMemoryAppSettings(async () => {
    const received: { save?: unknown; published?: unknown } = {};
    const open = useStorage(t, async () => ({
      projects: {
        async saveHostedProject(options: unknown) {
          received.save = options;
        },
      },
      publications: {
        async unpublishWorkflowProjectItem(path: string, reviewed: unknown) {
          received.published = { path, reviewed };
        },
      },
    }));
    await assert.rejects(executeWorkflowPublicationCommand({ kind: 'unknown' } as never), { status: 400 });
    assert.equal(open.mock.callCount(), 0);
    const save = {
      projectPath: 'test.rivet-project',
      contents: 'original',
      datasetsContents: null,
      saveIntent: 'save-as' as const,
      structuralMutation: { operationId: 'id', expiresAt: 'expiry', expectedSource: { id: 'original' } },
    };
    const reviewed = { expectedProjectId: 'original', expectedPublicationVersion: '1' };
    const expected = structuredClone({ save, published: { path: save.projectPath, reviewed } });
    const saving = saveHostedProject(save);
    const publishing = executeWorkflowPublicationCommand({
      kind: 'unpublish-endpoint',
      relativePath: save.projectPath,
      preconditions: reviewed,
    });
    save.contents = 'changed';
    save.structuralMutation.expectedSource.id = 'changed';
    reviewed.expectedProjectId = 'changed';
    await Promise.all([saving, publishing]);
    assert.deepEqual(received, expected);
  });
});

test('recording readers cannot bypass retention, deletion or history policy', async (t) => {
  await withMemoryAppSettings(async () => {
    const summary = { id: 'saved' };
    const unexpected = () => assert.fail('Unexpected raw recording operation');
    const restricted = {
      persistWorkflowExecutionRecording: unexpected,
      deleteWorkflowRecording: unexpected,
      listWorkflowRecordingRunsPage: unexpected,
      evidence: {},
    };
    useStorage(t, async () => ({
      recordings: { ...restricted, getWorkflowRecordingSummary: async () => summary },
    }));
    const reader = await getWorkflowRecordingReader();
    assert.equal(await reader.getWorkflowRecordingSummary('saved'), summary);
    for (const key of Object.keys(restricted)) assert.equal(key in reader, false, key);
  });
});

test('recording searches capture filters before acquisition and keep the original cancellation signal', async (t) => {
  await withMemoryAppSettings(async () => {
    const controller = new AbortController();
    const inputFilter = { path: 'input', operator: 'contains' as const, value: 'original' };
    const query = { workflowId: 'workflow', page: 1, pageSize: 10, inputFilter, signal: controller.signal };
    const results = { runs: [] };
    useStorage(t, async () => ({
      recordings: {
        async listWorkflowRecordingRunsPage(captured: WorkflowRecordingPageQuery) {
          assert.equal(captured.inputFilter?.value, 'original');
          assert.equal(captured.signal, controller.signal);
          assert.equal(captured.signal?.aborted, true);
          return results;
        },
      },
    }));
    const pending = listWorkflowRecordingRunsPage(query);
    inputFilter.value = 'changed';
    controller.abort();
    assert.equal(await pending, results);
  });
});
