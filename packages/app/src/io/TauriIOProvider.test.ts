import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { type CombinedDataset, serializeProject } from '@valerypopoff/rivet2-core';
import { createBlankProjectWithDefaultGraph } from '../utils/blankProject.js';
import { TauriIOProvider } from './TauriIOProvider.js';
import type { AppDatasetProvider } from '../providers/ProvidersContext.js';

/** Exercise the real Tauri API adapter without a native process or real files. */
function nativeFixture(t: TestContext, asBundle = false) {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const project = createBlankProjectWithDefaultGraph();
  const calls: string[] = [];
  const files = new Map<string, string>();
  const writes: string[] = [];
  const bundleReads: { projectFilePath?: string; bundleManifestPath?: string }[] = [];
  const dialogs: { cmd: string; options?: { filters?: { name: string; extensions: string[] }[] } }[] = [];
  let selectedPath: string | null = asBundle ? '/fixture/rivet-bundle.json' : '/fixture/project.rivet-project';
  let failWrite = false;
  const runtime: Record<string, unknown> = {};
  runtime.__TAURI_INTERNALS__ = {
    invoke: async (
      command: string,
      request: {
        path?: string;
        projectFilePath?: string;
        bundleManifestPath?: string;
        options?: { filters?: { name: string; extensions: string[] }[] };
      },
      options?: { headers: { path: string } },
    ) => {
      calls.push(command);
      if (command === 'read_project_bundle') bundleReads.push(request);
      if (command === 'plugin:dialog|open' || command === 'plugin:dialog|save')
        dialogs.push({ cmd: command, options: request.options });
      if (command === 'plugin:fs|exists') return files.has(request.path!);
      if (command === 'plugin:fs|write_text_file') {
        if (failWrite) throw 'native write failed';
        const path = decodeURIComponent(options!.headers.path);
        writes.push(path);
        files.set(path, new TextDecoder().decode(request as Uint8Array));
      }
      return command === 'plugin:dialog|open' || command === 'plugin:dialog|save'
        ? selectedPath
        : command === 'read_project_bundle' && asBundle
          ? {
              manifestPath: '/fixture/rivet-bundle.json',
              selectedProjectPath: request.projectFilePath?.endsWith('rivet-bundle.json')
                ? null
                : '/fixture/projects/root.rivet-project',
              manifestContents: JSON.stringify({
                format: 'rivet-project-bundle',
                schemaVersion: 1,
                requiredLoaderVersion: 2,
                exportingRuntimeVersion: 'fixture',
                rootArtifact: 'root',
                targets: [],
                references: [],
                plugins: [],
                artifacts: [
                  {
                    id: 'root',
                    projectId: project.metadata.id,
                    title: project.metadata.title,
                    version: 'latest',
                    revision: 'original',
                    project: { path: 'projects/root.rivet-project' },
                  },
                ],
              }),
              files: [
                {
                  path: 'projects/root.rivet-project',
                  sourceProjectPath: '/fixture/projects/root.rivet-project',
                  contents: serializeProject(project),
                },
              ],
            }
          : command === 'plugin:fs|read_text_file'
            ? new TextEncoder().encode(files.get(request.path!) ?? (serializeProject(project) as string))
            : false;
    },
  };
  Object.defineProperty(globalThis, 'window', { configurable: true, value: runtime });
  t.after(() => {
    if (descriptor) Object.defineProperty(globalThis, 'window', descriptor);
    else Reflect.deleteProperty(globalThis, 'window');
  });
  const imported: CombinedDataset[][] = [];
  const datasets = {
    importDatasetsForProject: async (_projectId: string, data: CombinedDataset[]) => {
      imported.push(data);
    },
    exportDatasetsForProject: async () => [],
  } as unknown as AppDatasetProvider;
  const provider = new TauriIOProvider(datasets, { allowDataFileNeighbor: async () => {} });
  return {
    provider,
    datasets,
    files,
    writes,
    selectPath: (path: string) => {
      selectedPath = path;
    },
    calls,
    bundleReads,
    dialogs,
    cancelDialog: () => {
      selectedPath = null;
    },
    project,
    imported,
    failWrite: () => {
      failWrite = true;
    },
  };
}

test('native Open picker offers project and explicit bundle filters and opens a selected JSON manifest', async (t) => {
  const fixture = nativeFixture(t, true);
  let loadedPath: string | undefined;
  await fixture.provider.loadProjectData(
    (loaded) => {
      loadedPath = loaded.path;
      assert.equal(loaded.project.metadata.id, fixture.project.metadata.id);
      assert.equal(fixture.imported.length, 0);
    },
    { deferCommit: true },
  );
  assert.equal(loadedPath, '/fixture/projects/root.rivet-project');
  assert.deepEqual(fixture.calls, ['plugin:dialog|open', 'read_project_bundle']);
  assert.deepEqual(fixture.dialogs[0]?.options?.filters, [
    { name: 'Rivet Project or Bundle', extensions: ['rivet-project', 'json'] },
    { name: 'Rivet Bundle (rivet-bundle.json)', extensions: ['json'] },
    { name: 'Rivet Project', extensions: ['rivet-project'] },
  ]);
});

test('cancelling the native Open picker performs no project reads or dataset imports', async (t) => {
  const fixture = nativeFixture(t, true);
  fixture.cancelDialog();
  await fixture.provider.loadProjectData(() => assert.fail('Cancelled picker must not open a project'));
  assert.deepEqual(fixture.calls, ['plugin:dialog|open']);
  assert.equal(fixture.imported.length, 0);
});

test('native Save picker stays project-only', async (t) => {
  const fixture = nativeFixture(t, true);
  fixture.cancelDialog();
  await fixture.provider.saveProjectData(fixture.project);
  assert.deepEqual(fixture.dialogs[0]?.options?.filters, [{ name: 'Rivet Project', extensions: ['rivet-project'] }]);
  assert.deepEqual(fixture.calls, ['plugin:dialog|save']);
});

test('native reads prepare datasets without side effects and honor guarded commit', async (t) => {
  const fixture = nativeFixture(t);
  const controller = new AbortController();
  const result = await fixture.provider.loadProjectDataNoPrompt('fixture.rivet-project', {
    deferCommit: true,
    signal: controller.signal,
  });
  assert.equal(result.project.metadata.id, fixture.project.metadata.id);
  assert.equal(fixture.imported.length, 0);
  assert.equal(await result.commit!(() => false), false);
  assert.equal(fixture.imported.length, 0);
  assert.equal(await result.commit!(() => true), true);
  assert.equal(fixture.imported.length, 1);
  controller.abort();
  assert.equal(await result.commit!(() => true), false);
  assert.equal(fixture.imported.length, 1);
});

test('opening a native bundle manifest returns its actual project save path and imports only after guarded commit', async (t) => {
  const fixture = nativeFixture(t, true);
  const result = await fixture.provider.loadProjectDataNoPrompt('/fixture/rivet-bundle.json', { deferCommit: true });
  assert.equal(result.path, '/fixture/projects/root.rivet-project');
  assert.equal(result.project.metadata.id, fixture.project.metadata.id);
  assert.equal(fixture.imported.length, 0);
  assert.equal(await result.commit!(() => true), true);
  assert.equal(fixture.imported.length, 1);
  assert.deepEqual(fixture.calls, ['read_project_bundle']);
});

test('a pre-cancelled native load performs no filesystem IO', async (t) => {
  const fixture = nativeFixture(t);
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    fixture.provider.loadProjectDataNoPrompt('fixture.rivet-project', { signal: controller.signal }),
    /abort/i,
  );
  assert.deepEqual(fixture.calls, []);
});

test('desktop run passes its remembered manifest to native IO and does not silently discard it', async (t) => {
  const fixture = nativeFixture(t, true);
  await fixture.provider.readProjectBundle('/fixture/projects/root.rivet-project', '/fixture/rivet-bundle.json');
  assert.equal(fixture.bundleReads[0]?.projectFilePath, '/fixture/projects/root.rivet-project');
  assert.equal(fixture.bundleReads[0]?.bundleManifestPath, '/fixture/rivet-bundle.json');
});

test('individual bundled member opens retain membership and tab reloads use the remembered manifest', async (t) => {
  const fixture = nativeFixture(t, true);
  const result = await fixture.provider.loadProjectDataNoPrompt('/fixture/projects/root.rivet-project', {
    deferCommit: true,
    bundleManifestPath: '/fixture/rivet-bundle.json',
  });
  assert.equal(result.bundleProjects, undefined);
  assert.equal(result.bundleManifestPath, '/fixture/rivet-bundle.json');
  assert.equal(result.path, '/fixture/projects/root.rivet-project');
  assert.equal(fixture.bundleReads[0]?.bundleManifestPath, '/fixture/rivet-bundle.json');
});

test('a missing remembered bundle rejects before standalone execution', async (t) => {
  const fixture = nativeFixture(t);
  await assert.rejects(
    fixture.provider.readProjectBundle('/fixture/project.rivet-project', '/fixture/rivet-bundle.json'),
    /Reopen rivet-bundle.json/,
  );
});

test('native Save As and Open use only the neighboring data file, even with unusual project paths', async (t) => {
  const { project, provider, datasets, files, writes, selectPath, imported } = nativeFixture(t);
  const dataset = { meta: { projectId: project.metadata.id, id: 'sample' }, data: { id: 'sample', rows: [] } };
  t.mock.method(datasets, 'exportDatasetsForProject', async () => [dataset]);
  for (const [path, sidecar] of [
    ['/fixture/Book.RIVET-PROJECT', '/fixture/Book.rivet-data'],
    ['C:\\my.rivet-projects\\Book.v2.rivet-project', 'C:\\my.rivet-projects\\Book.v2.rivet-data'],
    ['/fixture/Book', '/fixture/Book.rivet-data'],
  ] as const) {
    selectPath(path);
    assert.equal(await provider.saveProjectData(project), path);
    assert.deepEqual(writes.splice(0), [path, sidecar]);
    assert.deepEqual(JSON.parse(files.get(sidecar)!), { datasets: [dataset] });
    const loaded = await provider.loadProjectDataNoPrompt(path);
    assert.equal(loaded.project.metadata.id, project.metadata.id);
    assert.deepEqual(imported.shift(), [dataset]);
  }
});

test('an empty dataset export clears an existing sidecar without creating one for a new project', async (t) => {
  const { provider, project, files, writes } = nativeFixture(t);
  const path = '/fixture/Book.rivet-project';
  const sidecar = '/fixture/Book.rivet-data';
  await provider.saveProjectDataNoPrompt(project, path);
  assert.deepEqual(writes.splice(0), [path]);
  files.set(sidecar, '{"datasets":[{"old":true}]}');
  await provider.saveProjectDataNoPrompt(project, path);
  assert.deepEqual(writes, [path, sidecar]);
  assert.deepEqual(JSON.parse(files.get(sidecar)!), { datasets: [] });
});

test('native save refuses a data file as the project destination before writing', async (t) => {
  const { provider, project, writes } = nativeFixture(t);
  await assert.rejects(provider.saveProjectDataNoPrompt(project, '/fixture/Book.RIVET-DATA'), /rivet-project/);
  assert.deepEqual(writes, []);
});

test('a failed dataset export cannot overwrite the project or its legacy attachments', async (t) => {
  const { provider, project, datasets, writes } = nativeFixture(t);
  t.mock.method(datasets, 'exportDatasetsForProject', async () => {
    throw new Error('Dataset storage unavailable');
  });
  await assert.rejects(provider.saveProjectDataNoPrompt(project, '/fixture/Book.rivet-project'), /storage unavailable/);
  assert.deepEqual(writes, []);
});

test('native save rejects a failed write instead of acknowledging persistence', async (t) => {
  const fixture = nativeFixture(t);
  fixture.failWrite();
  await assert.rejects(
    fixture.provider.saveProjectDataNoPrompt(fixture.project, 'fixture.rivet-project'),
    (error) => error === 'native write failed',
  );
  assert.deepEqual(fixture.calls, ['plugin:fs|exists', 'plugin:fs|write_text_file']);
});
