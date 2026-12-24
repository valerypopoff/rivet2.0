import assert from 'node:assert/strict';
import test from 'node:test';
import {
  deserializeProject,
  serializeProject,
  type DataId,
  type ExecutionRecorder,
  type GraphId,
  type Project,
  type ProjectId,
} from '@valerypopoff/rivet2-core';
import React from 'react';
import { JSDOM } from 'jsdom';
import { createRoot } from 'react-dom/client';
import { act } from 'react-dom/test-utils';
import { getDefaultStore } from 'jotai';
import { toast } from 'react-toastify';
import type { IOProvider, PathBasedIOProvider } from '../../io/IOProvider.js';
import { createEmptyEvaluationProjectData, InMemoryEvaluationRunStore } from '@valerypopoff/rivet2-evaluations';
import {
  evaluationLibraryLoadState,
  importProjectEvaluationsState,
  initializeEvaluationLibraryState,
} from '../../state/evaluations.js';
import { useSaveProject } from '../useSaveProject.js';
import { graphRunningState } from '../../state/dataFlow.js';
import { executionSnapshotsState } from '../../state/projectExecutionSnapshot.js';
import { ProvidersProvider } from '../../providers/ProvidersContext.js';
import { MemoryStaticDataStore } from '../../providers/StaticDataStore.js';
import { HostCallbacksProvider, type RivetAppHostProjectSavedEvent } from '../../providers/HostCallbacksContext.js';
import { ExecutorSessionProvider } from '../../providers/ExecutorSessionContext.js';
import {
  activateLoadedRecordingState,
  currentProjectLoadedRecordingState,
  loadedRecordingState,
  recordingTabIndicatorsState,
  recordingPlaybackStartingState,
} from '../../state/execution.js';
import { graphState } from '../../state/graph.js';
import { selectedOpeningProjectTabIdState } from '../../state/openingProjectTabs.js';
import { projectEditorStateByProjectIdState } from '../../state/projectEditor.js';
import {
  loadedProjectState,
  openedProjectSnapshotsState,
  projectDataState,
  projectDataUnsavedChangesState,
  projectState,
  projectUnsavedChangesState,
  projectsState,
  savedProjectContentDigestsState,
} from '../../state/savedGraphs.js';
import { configureHybridStorageBackend, MemoryAsyncStorage } from '../../state/storage.js';
import { createBlankProjectWithDefaultGraph } from '../../utils/blankProject.js';
import { addOpenedProject } from '../../utils/openedProjects.js';
import type { RivetWorkspaceHost } from '../../host.js';
import { useWorkspaceHostSave } from './useWorkspaceHostSave.js';

type SaveableIOProvider = IOProvider &
  Partial<PathBasedIOProvider> & {
    canSaveProjectDataNoPrompt(path: string): boolean;
    saveProjectDataNoPrompt(project: Project, path: string): Promise<string | void>;
  };

test('hosted identity-changing Save As preserves its source and only opens a confirmed current copy', async (t) => {
  for (const scenario of ['current', 'switched', 'closed-reopened', 'replacement', 'running'] as const) {
    await t.test(scenario, async () => {
      const copy = createBlankProjectWithDefaultGraph();
      copy.metadata.title = 'Saved copy';
      let release!: () => void;
      const pending = new Promise<void>((resolve) => {
        release = resolve;
      });
      let reads = 0,
        datasetCommits = 0;
      const fixture = await mountSaveHost(
        createSaveableIOProvider({
          saveProjectData: async () => {
            await pending;
            return {
              kind: 'created-project',
              path: 'copy.rivet-project',
              projectId: copy.metadata.id,
              revisionId: 'copy-revision',
              title: copy.metadata.title,
            };
          },
          readPathAsString: async () => '',
          openFilePath: async () => '',
          loadProjectDataNoPrompt: async () => {
            reads++;
            const loaded = scenario === 'replacement' ? createBlankProjectWithDefaultGraph() : copy;
            return {
              project: loaded,
              evaluation: { evaluationData: createEmptyEvaluationProjectData(), evaluationDatasets: [] },
              commit: async (isCurrent) => {
                if (!isCurrent()) return false;
                datasetCommits++;
                return true;
              },
            };
          },
        }),
      );
      const store = getDefaultStore();
      const sourceId = store.get(projectState).metadata.id;
      const sourcePath = store.get(loadedProjectState).path;
      const sourceTabPath = store.get(projectsState).openedProjects[sourceId]?.fsPath;
      const cleanBefore = store.get(savedProjectContentDigestsState)[sourceId];
      let saving!: Promise<boolean>;
      try {
        await act(async () => {
          if (scenario === 'running') store.set(graphRunningState, true);
          saving = fixture.saveProjectAs();
          await Promise.resolve();
        });
        await act(async () => {
          if (scenario === 'switched') {
            const other = createBlankProjectWithDefaultGraph();
            store.set(projectState, other);
            store.set(projectsState, (state) => addOpenedProject(state, other));
          }
          if (scenario === 'closed-reopened') {
            const original = store.get(projectsState);
            store.set(projectsState, { openedProjects: {}, openedProjectsSortedIds: [] });
            store.set(projectsState, original);
          }
          release();
          assert.equal(await saving, true);
        });
        assert.equal(store.get(projectsState).openedProjects[sourceId]?.fsPath, sourceTabPath);
        assert.equal(store.get(savedProjectContentDigestsState)[sourceId], cleanBefore);
        assert.equal(store.get(projectUnsavedChangesState)[sourceId], true);
        const autoOpened = scenario === 'current' || scenario === 'running';
        assert.equal(reads, scenario === 'switched' || scenario === 'closed-reopened' ? 0 : 1);
        assert.equal(datasetCommits, autoOpened ? 1 : 0);
        assert.equal(Boolean(store.get(projectsState).openedProjects[copy.metadata.id]), autoOpened);
        if (autoOpened) {
          assert.equal(store.get(projectState).metadata.id, copy.metadata.id);
          assert.equal(store.get(loadedProjectState).path, 'copy.rivet-project');
        } else assert.notEqual(store.get(loadedProjectState).path, 'copy.rivet-project');
        if (scenario === 'running') assert.equal(store.get(executionSnapshotsState)[sourceId]?.graphRunning, true);
        if (!autoOpened && scenario !== 'switched') assert.equal(store.get(loadedProjectState).path, sourcePath);
      } finally {
        release();
        await saving;
        await fixture.unmount();
      }
    });
  }
});

type MountedSaveHost = {
  saveCurrentProject: RivetWorkspaceHost['saveCurrentProject'];
  saveProjectAs(): Promise<boolean>;
  unmount(): Promise<void>;
};

test('download-only saves retain dirty baselines and emit no durable save acknowledgement', async () => {
  let downloads = 0;
  let savedEvents = 0;
  const fixture = await mountSaveHost(
    {
      ...createSaveableIOProvider({
        saveProjectData: async () => {
          downloads++;
          return 'export.rivet-project';
        },
      }),
      projectSaveConfirmation: 'download-only',
    },
    () => {
      savedEvents++;
    },
    { loaded: false, path: null },
  );
  const store = getDefaultStore();
  const id = store.get(projectState).metadata.id;
  const baseline = store.get(savedProjectContentDigestsState)[id];
  try {
    let saved: boolean | undefined;
    await act(async () => {
      saved = await fixture.saveCurrentProject();
    });
    assert.equal(saved, false);
    assert.equal(downloads, 1);
    assert.equal(savedEvents, 0);
    assert.equal(store.get(projectUnsavedChangesState)[id], true);
    assert.equal(store.get(savedProjectContentDigestsState)[id], baseline);
  } finally {
    await fixture.unmount();
  }
});

test('public workspace save shares one persistence operation, marks the project clean, and emits once', async () => {
  let persistenceCount = 0;
  let savedEventCount = 0;
  let savedEvent: RivetAppHostProjectSavedEvent | undefined;
  let persistedProject: Project | undefined;
  let resolvePersistence!: () => void;
  let persistenceStarted!: () => void;
  const persistenceStartedPromise = new Promise<void>((resolve) => {
    persistenceStarted = resolve;
  });
  const persistenceGate = new Promise<void>((resolve) => {
    resolvePersistence = resolve;
  });
  const ioProvider = createSaveableIOProvider({
    async saveProjectDataNoPrompt(project) {
      persistenceCount += 1;
      persistedProject = project;
      persistenceStarted();
      await persistenceGate;
    },
  });
  const fixture = await mountSaveHost(ioProvider, (event) => {
    savedEventCount += 1;
    savedEvent = event;
  });
  const store = getDefaultStore();
  const projectId = store.get(projectState).metadata.id as ProjectId;

  try {
    let firstSave!: Promise<boolean>;
    let secondSave!: Promise<boolean>;
    await act(async () => {
      firstSave = fixture.saveCurrentProject();
      secondSave = fixture.saveCurrentProject();
      await persistenceStartedPromise;
    });
    assert.strictEqual(secondSave, firstSave);

    assert.equal(persistenceCount, 1);
    let results: boolean[] = [];
    await act(async () => {
      resolvePersistence();
      results = await Promise.all([firstSave, secondSave]);
    });

    assert.deepEqual(results, [true, true]);
    assert.equal(savedEventCount, 1);
    assert.equal(savedEvent?.project.metadata.id, projectId);
    assert.equal(savedEvent?.path, 'project.rivet-project');
    assert.equal(savedEvent?.saveAs, false);
    const persistedMainGraph = persistedProject?.graphs[persistedProject.metadata.mainGraphId as GraphId];
    assert.equal(persistedMainGraph?.metadata?.description, 'Unsaved live graph edit');
    assert.equal(store.get(projectUnsavedChangesState)[projectId], false);
    assert.equal(store.get(projectDataUnsavedChangesState)[projectId], false);
    assert.equal(typeof store.get(savedProjectContentDigestsState)[projectId], 'string');
  } finally {
    await fixture.unmount();
  }
});

test('an in-flight save cannot replace another active tab path or redirect its next save', async () => {
  const savedPaths: string[] = [];
  let resolveFirstSave!: () => void;
  let firstSaveStarted!: () => void;
  const firstSaveStartedPromise = new Promise<void>((resolve) => {
    firstSaveStarted = resolve;
  });
  const firstSaveGate = new Promise<void>((resolve) => {
    resolveFirstSave = resolve;
  });
  const ioProvider = createSaveableIOProvider({
    async saveProjectDataNoPrompt(_project, path) {
      savedPaths.push(path);
      if (savedPaths.length === 1) {
        firstSaveStarted();
        await firstSaveGate;
      }
    },
  });
  const fixture = await mountSaveHost(ioProvider, undefined, { loaded: true, path: 'project-a.rivet-project' });
  const store = getDefaultStore();
  const projectA = store.get(projectState);
  const projectAId = projectA.metadata.id as ProjectId;
  const projectBWithData = createBlankProjectWithDefaultGraph();
  const { data: _projectBData, ...projectB } = projectBWithData;
  const projectBId = projectB.metadata.id as ProjectId;
  const projectBGraph = projectB.graphs[projectB.metadata.mainGraphId as GraphId]!;

  try {
    let firstSave!: Promise<boolean>;
    await act(async () => {
      firstSave = fixture.saveCurrentProject();
      await firstSaveStartedPromise;
    });

    await act(async () => {
      store.set(projectState, projectB);
      store.set(graphState, projectBGraph);
      store.set(loadedProjectState, { loaded: true, path: 'project-b.rivet-project' });
      store.set(
        projectsState,
        addOpenedProject(
          addOpenedProject({ openedProjects: {}, openedProjectsSortedIds: [] }, projectA, {
            fsPath: 'project-a.rivet-project',
          }),
          projectB,
          { fsPath: 'project-b.rivet-project' },
        ),
      );
      store.set(projectUnsavedChangesState, { [projectAId]: true, [projectBId]: true });
      resolveFirstSave();
      assert.equal(await firstSave, true);
    });

    assert.equal(store.get(loadedProjectState).path, 'project-b.rivet-project');
    assert.equal(store.get(projectsState).openedProjects[projectAId]?.fsPath, 'project-a.rivet-project');
    assert.equal(store.get(projectsState).openedProjects[projectBId]?.fsPath, 'project-b.rivet-project');

    await act(async () => {
      assert.equal(await fixture.saveCurrentProject(), true);
    });

    assert.deepEqual(savedPaths, ['project-a.rivet-project', 'project-b.rivet-project']);
  } finally {
    await fixture.unmount();
  }
});

test('only a project with unimported evaluation attachments is prevented from overwriting its source', async () => {
  let writes = 0;
  const fixture = await mountSaveHost(
    createSaveableIOProvider({
      async saveProjectDataNoPrompt() {
        writes++;
      },
    }),
    () => {},
    { loaded: true, path: 'original.rivet-project' },
  );
  const store = getDefaultStore();
  const projectId = store.get(projectState).metadata.id;
  const source = { evaluationDatasets: [{ id: 'dataset', name: 'Only copy', fields: [], cases: [] }] };
  const local = new InMemoryEvaluationRunStore();
  const read = local.getLibrary.bind(local);
  const committed = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  local.putLibrary = () => {
    started.resolve();
    return committed.promise;
  };
  local.getLibrary = async () => {
    throw new Error('Unavailable');
  };
  try {
    await act(async () => {
      store.set(initializeEvaluationLibraryState, local, () => true);
      store.set(importProjectEvaluationsState, 'another' as ProjectId, source);
      assert.equal(await fixture.saveCurrentProject(), true);
      store.set(importProjectEvaluationsState, projectId, source);
      assert.equal(await fixture.saveCurrentProject(), false);
      assert.equal(writes, 1);
      local.getLibrary = read;
      store.get(evaluationLibraryLoadState)!.failure!.retry();
      await started.promise;
      const saving = fixture.saveCurrentProject();
      assert.equal(writes, 1);
      committed.resolve();
      assert.equal(await saving, true);
      assert.equal(writes, 2);
    });
  } finally {
    store.set(initializeEvaluationLibraryState, undefined, () => true);
    await fixture.unmount();
  }
});

test('an in-place provider can return the canonical path after a remote move', async () => {
  let savedEvent: RivetAppHostProjectSavedEvent | undefined;
  const ioProvider = createSaveableIOProvider({
    async saveProjectDataNoPrompt(_project, path) {
      assert.equal(path, 'project-before-move.rivet-project');
      return 'Moved/project-after-move.rivet-project';
    },
  });
  const fixture = await mountSaveHost(
    ioProvider,
    (event) => {
      savedEvent = event;
    },
    { loaded: true, path: 'project-before-move.rivet-project' },
  );
  const store = getDefaultStore();
  const projectId = store.get(projectState).metadata.id as ProjectId;

  try {
    await act(async () => {
      assert.equal(await fixture.saveCurrentProject(), true);
    });

    assert.equal(store.get(loadedProjectState).path, 'Moved/project-after-move.rivet-project');
    assert.equal(store.get(projectsState).openedProjects[projectId]?.fsPath, 'Moved/project-after-move.rivet-project');
    assert.equal(savedEvent?.path, 'Moved/project-after-move.rivet-project');
    assert.equal(savedEvent?.pathChangedWhileSaving, false);
  } finally {
    await fixture.unmount();
  }
});

test('a completed older save preserves newer inactive project state, path, and tab metadata', async () => {
  let savedEvent: RivetAppHostProjectSavedEvent | undefined;
  let resolveSave!: () => void;
  let saveStarted!: () => void;
  const saveStartedPromise = new Promise<void>((resolve) => {
    saveStarted = resolve;
  });
  const saveGate = new Promise<void>((resolve) => {
    resolveSave = resolve;
  });
  const ioProvider = createSaveableIOProvider({
    async saveProjectDataNoPrompt() {
      saveStarted();
      await saveGate;
    },
  });
  const fixture = await mountSaveHost(
    ioProvider,
    (event) => {
      savedEvent = event;
    },
    { loaded: true, path: 'project-a.rivet-project' },
  );
  const store = getDefaultStore();
  const projectA = store.get(projectState);
  const projectAId = projectA.metadata.id as ProjectId;
  const projectAData = store.get(projectDataState);
  const projectBWithData = createBlankProjectWithDefaultGraph();
  const { data: _projectBData, ...projectB } = projectBWithData;
  const projectBGraph = projectB.graphs[projectB.metadata.mainGraphId as GraphId]!;
  const newerProjectA = {
    ...projectA,
    metadata: {
      ...projectA.metadata,
      title: 'Renamed while save was pending',
      description: 'Edited after the save started',
    },
  };
  const newerProjectAData = { ...(projectAData ?? {}), 'data-after-save': 'newer' };

  try {
    let save!: Promise<boolean>;
    await act(async () => {
      save = fixture.saveCurrentProject();
      await saveStartedPromise;
    });

    await act(async () => {
      store.set(projectState, projectB);
      store.set(graphState, projectBGraph);
      store.set(loadedProjectState, { loaded: true, path: 'project-b.rivet-project' });
      store.set(
        projectsState,
        addOpenedProject(
          addOpenedProject(store.get(projectsState), newerProjectA, {
            fsPath: 'renamed-project-a.rivet-project',
          }),
          projectB,
          { fsPath: 'project-b.rivet-project' },
        ),
      );
      store.set(openedProjectSnapshotsState, {
        [projectAId]: { project: newerProjectA, data: newerProjectAData },
      });
      resolveSave();
      assert.equal(await save, true);
    });
    assert.equal(store.get(projectsState).openedProjects[projectAId]?.title, 'Renamed while save was pending');
    assert.equal(store.get(projectsState).openedProjects[projectAId]?.fsPath, 'renamed-project-a.rivet-project');

    assert.equal(store.get(loadedProjectState).path, 'project-b.rivet-project');
    assert.equal(
      store.get(openedProjectSnapshotsState)[projectAId]?.project.metadata.description,
      'Edited after the save started',
    );
    assert.deepEqual(store.get(openedProjectSnapshotsState)[projectAId]?.data, newerProjectAData);
    assert.equal(store.get(projectUnsavedChangesState)[projectAId], true);
    assert.equal(store.get(projectDataUnsavedChangesState)[projectAId], true);
    assert.equal(savedEvent?.hasNewerUnsavedChanges, true);
    assert.equal(savedEvent?.pathChangedWhileSaving, true);
  } finally {
    await fixture.unmount();
  }
});

test('public workspace save returns false when Save As is cancelled', async () => {
  let savedEventCount = 0;
  const ioProvider = createSaveableIOProvider({
    async saveProjectData() {
      return undefined;
    },
  });
  const fixture = await mountSaveHost(
    ioProvider,
    () => {
      savedEventCount += 1;
    },
    { loaded: false, path: null },
  );
  const store = getDefaultStore();
  const projectId = store.get(projectState).metadata.id as ProjectId;

  try {
    let saved = true;
    await act(async () => {
      saved = await fixture.saveCurrentProject();
    });
    assert.equal(saved, false);
    assert.equal(savedEventCount, 0);
    assert.equal(store.get(projectUnsavedChangesState)[projectId], true);
    assert.equal(store.get(projectDataUnsavedChangesState)[projectId], true);
  } finally {
    await fixture.unmount();
  }
});

test('save captures static data before awaits and keeps later data edits dirty', async () => {
  let serialized: string | undefined;
  let finish!: () => void;
  let started!: () => void;
  const gate = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const saving = new Promise<void>((resolve) => {
    started = resolve;
  });
  const fixture = await mountSaveHost(
    createSaveableIOProvider({
      async saveProjectDataNoPrompt(project) {
        started();
        await gate;
        serialized = serializeProject(project) as string;
      },
    }),
  );
  const store = getDefaultStore();
  const projectId = store.get(projectState).metadata.id;
  const id = 'saved-payload' as DataId;
  try {
    let save!: Promise<boolean>;
    await act(async () => {
      store.set(projectDataState, { [id]: 'original payload' });
      save = fixture.saveCurrentProject();
      await saving;
    });
    await act(async () => {
      store.set(projectDataState, { [id]: 'newer payload' });
      finish();
      assert.equal(await save, true);
    });
    assert.deepEqual(deserializeProject(serialized)[0].data, { [id]: 'original payload' });
    assert.deepEqual(store.get(projectDataState), { [id]: 'newer payload' });
    assert.equal(store.get(projectDataUnsavedChangesState)[projectId], true);
  } finally {
    finish();
    await fixture.unmount();
  }
});

test('public workspace save remains successful when the host save observer throws', async () => {
  let persistenceCount = 0;
  let savedEventCount = 0;
  const ioProvider = createSaveableIOProvider({
    async saveProjectDataNoPrompt() {
      persistenceCount += 1;
    },
  });
  const fixture = await mountSaveHost(ioProvider, () => {
    savedEventCount += 1;
    throw new Error('host observer failed');
  });
  const store = getDefaultStore();
  const projectId = store.get(projectState).metadata.id as ProjectId;

  try {
    let saved = false;
    await act(async () => {
      saved = await fixture.saveCurrentProject();
    });
    assert.equal(saved, true);
    assert.equal(persistenceCount, 1);
    assert.equal(savedEventCount, 1);
    assert.equal(store.get(projectUnsavedChangesState)[projectId], false);
    assert.equal(store.get(projectDataUnsavedChangesState)[projectId], false);
  } finally {
    await fixture.unmount();
  }
});

test('public workspace save returns false when persistence fails', async (t) => {
  const errors = t.mock.method(toast, 'error', () => 'fixture-error');
  let savedEventCount = 0;
  const ioProvider = createSaveableIOProvider({
    async saveProjectDataNoPrompt() {
      throw new Error('persistence failed');
    },
  });
  const fixture = await mountSaveHost(ioProvider, () => {
    savedEventCount += 1;
  });
  const store = getDefaultStore();
  const projectId = store.get(projectState).metadata.id as ProjectId;

  try {
    let saved = true;
    await act(async () => {
      saved = await fixture.saveCurrentProject();
    });
    assert.equal(saved, false);
    assert.equal(savedEventCount, 0);
    assert.equal(store.get(projectUnsavedChangesState)[projectId], true);
    assert.equal(store.get(projectDataUnsavedChangesState)[projectId], true);
    assert.equal(errors.mock.callCount(), 1);
  } finally {
    await fixture.unmount();
  }
});

test('saving a recording snapshot warns without attempting persistence or marking it clean', async (t) => {
  const warnings = t.mock.method(toast, 'warn', () => 'fixture-warning');
  const errors = t.mock.method(toast, 'error', () => 'fixture-error');
  let writes = 0;
  const fixture = await mountSaveHost(
    createSaveableIOProvider({
      async saveProjectDataNoPrompt() {
        writes++;
      },
    }),
    undefined,
    { loaded: true, path: 'recording://run/replay.rivet-project' },
  );
  const store = getDefaultStore();
  const id = store.get(projectState).metadata.id;
  const baseline = store.get(savedProjectContentDigestsState)[id];
  try {
    await act(async () => {
      assert.equal(await fixture.saveCurrentProject(), false);
    });
    assert.equal(writes, 0);
    assert.equal(warnings.mock.callCount(), 1);
    assert.equal(warnings.mock.calls[0]!.arguments[0], 'Recording replay projects are read-only.');
    assert.equal(errors.mock.callCount(), 0);
    assert.equal(store.get(projectUnsavedChangesState)[id], true);
    assert.equal(store.get(savedProjectContentDigestsState)[id], baseline);
  } finally {
    await fixture.unmount();
  }
});

test('Save As keeps a recording attached to the new editable file without attempting an in-place write', async () => {
  for (const path of ['recording://run/replay.rivet-project', null]) {
    let saveAsCalls = 0;
    let inPlaceCalls = 0;
    const fixture = await mountSaveHost(
      createSaveableIOProvider({
        async saveProjectData() {
          saveAsCalls++;
          return 'saved-copy.rivet-project';
        },
        async saveProjectDataNoPrompt() {
          inPlaceCalls++;
        },
      }),
      undefined,
      { loaded: path != null, path },
    );
    const store = getDefaultStore();
    const id = store.get(projectState).metadata.id;
    store.set(activateLoadedRecordingState, {
      projectId: id,
      projectPath: path,
      path: 'original.rivet-recording',
      recorder: { events: [] } as unknown as ExecutionRecorder,
      summary: { status: 'succeeded', createdAt: '', durationMs: 0 },
    });
    try {
      await act(async () => {
        assert.equal(await fixture.saveProjectAs(), true);
      });
      assert.equal(saveAsCalls, 1);
      assert.equal(inPlaceCalls, 0);
      assert.equal(store.get(loadedProjectState).path, 'saved-copy.rivet-project');
      assert.equal(store.get(currentProjectLoadedRecordingState)?.projectPath, 'saved-copy.rivet-project');
      assert.equal(store.get(recordingTabIndicatorsState)[id]?.projectPath, 'saved-copy.rivet-project');
    } finally {
      await fixture.unmount();
    }
  }
});

test('an in-place save does not replace a loaded recording or reset its playback reservation', async () => {
  const fixture = await mountSaveHost(createSaveableIOProvider({}));
  const store = getDefaultStore();
  const selected = {
    projectId: store.get(projectState).metadata.id,
    projectPath: 'project.rivet-project',
    path: 'run.rivet-recording',
    recorder: { events: [] } as unknown as ExecutionRecorder,
  };
  store.set(activateLoadedRecordingState, selected);
  store.set(recordingPlaybackStartingState, true);
  try {
    await act(async () => {
      assert.equal(await fixture.saveCurrentProject(), true);
    });
    assert.equal(store.get(loadedRecordingState), selected);
    assert.equal(store.get(recordingPlaybackStartingState), true);
  } finally {
    await fixture.unmount();
  }
});

test('public workspace save returns false when save preparation fails', async () => {
  let persistenceCount = 0;
  let savedEventCount = 0;
  const ioProvider = createSaveableIOProvider({
    canSaveProjectDataNoPrompt() {
      throw new Error('capability check failed');
    },
    async saveProjectDataNoPrompt() {
      persistenceCount += 1;
    },
  });
  const fixture = await mountSaveHost(ioProvider, () => {
    savedEventCount += 1;
  });

  try {
    let saved = true;
    await act(async () => {
      saved = await fixture.saveCurrentProject();
    });
    assert.equal(saved, false);
    assert.equal(persistenceCount, 0);
    assert.equal(savedEventCount, 0);
  } finally {
    await fixture.unmount();
  }
});

test('public workspace save returns false when there is no active saveable project', async () => {
  let persistenceCount = 0;
  const ioProvider = createSaveableIOProvider({
    async saveProjectDataNoPrompt() {
      persistenceCount += 1;
    },
  });
  const fixture = await mountSaveHost(ioProvider, undefined, undefined, false);

  try {
    assert.equal(await fixture.saveCurrentProject(), false);
    assert.equal(persistenceCount, 0);
  } finally {
    await fixture.unmount();
  }
});

test('a successful project save remains successful when its browser recovery write fails', async () => {
  let saves = 0;
  const fixture = await mountSaveHost(
    createSaveableIOProvider({
      async saveProjectDataNoPrompt() {
        saves++;
      },
    }),
  );
  const previous = configureHybridStorageBackend({
    getItem: async () => null,
    setItem: async (key) => {
      if (key.startsWith('workspace-recovery/')) throw new Error('quota exceeded');
    },
    removeItem: async () => {},
  });
  try {
    let result = false;
    await act(async () => {
      result = await fixture.saveCurrentProject();
    });
    assert.equal(result, true);
    assert.equal(saves, 1);
    const store = getDefaultStore();
    assert.equal(store.get(projectUnsavedChangesState)[store.get(projectState).metadata.id], false);
  } finally {
    configureHybridStorageBackend(previous);
    await fixture.unmount();
  }
});

async function mountSaveHost(
  ioProvider: SaveableIOProvider,
  onProjectSaved?: (event: RivetAppHostProjectSavedEvent) => void,
  loadedProject: { loaded: boolean; path: string | null } = { loaded: true, path: 'project.rivet-project' },
  openProject = true,
): Promise<MountedSaveHost> {
  const dom = new JSDOM('<div id="root"></div>', { url: 'https://rivet.test/' });
  const restoreGlobals = installDomGlobals(dom);
  const restoreStorageBackend = configureHybridStorageBackend(new MemoryAsyncStorage());
  const store = getDefaultStore();
  const projectWithData = createBlankProjectWithDefaultGraph();
  const { data: _data, ...project } = projectWithData;
  const projectId = project.metadata.id as ProjectId;
  const mainGraph = project.graphs[project.metadata.mainGraphId as GraphId]!;
  const previousState = {
    executionSnapshots: store.get(executionSnapshotsState),
    loadedRecording: store.get(loadedRecordingState),
    recordingIndicators: store.get(recordingTabIndicatorsState),
    recordingStarting: store.get(recordingPlaybackStartingState),
    graph: store.get(graphState),
    loadedProject: store.get(loadedProjectState),
    openedProjectSnapshots: store.get(openedProjectSnapshotsState),
    projectData: store.get(projectDataState),
    project: store.get(projectState),
    projectEditorStateByProjectId: store.get(projectEditorStateByProjectIdState),
    projectDataUnsavedChanges: store.get(projectDataUnsavedChangesState),
    projectUnsavedChanges: store.get(projectUnsavedChangesState),
    projects: store.get(projectsState),
    savedProjectContentDigests: store.get(savedProjectContentDigestsState),
    selectedOpeningProjectTabId: store.get(selectedOpeningProjectTabIdState),
  };

  store.set(projectState, project);
  store.set(graphState, {
    ...mainGraph,
    metadata: {
      ...mainGraph.metadata!,
      description: 'Unsaved live graph edit',
    },
  });
  store.set(projectDataState, projectWithData.data);
  store.set(loadedProjectState, loadedProject);
  store.set(
    projectsState,
    openProject
      ? addOpenedProject({ openedProjects: {}, openedProjectsSortedIds: [] }, project)
      : { openedProjects: {}, openedProjectsSortedIds: [] },
  );
  store.set(openedProjectSnapshotsState, {});
  store.set(selectedOpeningProjectTabIdState, undefined);
  store.set(projectUnsavedChangesState, { [projectId]: true });
  store.set(projectDataUnsavedChangesState, { [projectId]: true });
  store.set(savedProjectContentDigestsState, {});

  let saveCurrentProject: (() => Promise<boolean>) | undefined;
  let saveProjectAs: (() => Promise<boolean>) | undefined;
  function Harness() {
    saveCurrentProject = useWorkspaceHostSave();
    const save = useSaveProject();
    saveProjectAs = () => save.saveProjectAs();
    return null;
  }

  const root = createRoot(dom.window.document.getElementById('root')!);
  await act(async () => {
    root.render(
      <ProvidersProvider providers={{ io: ioProvider, staticData: new MemoryStaticDataStore() }}>
        <HostCallbacksProvider callbacks={{ onProjectSaved }}>
          <ExecutorSessionProvider>
            <Harness />
          </ExecutorSessionProvider>
        </HostCallbacksProvider>
      </ProvidersProvider>,
    );
  });
  assert.ok(saveCurrentProject);
  assert.ok(saveProjectAs);

  return {
    saveCurrentProject,
    saveProjectAs,
    async unmount() {
      await act(async () => root.unmount());
      store.set(graphState, previousState.graph);
      store.set(loadedProjectState, previousState.loadedProject);
      store.set(openedProjectSnapshotsState, previousState.openedProjectSnapshots);
      store.set(projectState, previousState.project);
      store.set(projectDataState, previousState.projectData);
      store.set(projectEditorStateByProjectIdState, previousState.projectEditorStateByProjectId);
      store.set(projectDataUnsavedChangesState, previousState.projectDataUnsavedChanges);
      store.set(projectUnsavedChangesState, previousState.projectUnsavedChanges);
      store.set(projectsState, previousState.projects);
      store.set(savedProjectContentDigestsState, previousState.savedProjectContentDigests);
      store.set(selectedOpeningProjectTabIdState, previousState.selectedOpeningProjectTabId);
      store.set(loadedRecordingState, previousState.loadedRecording);
      store.set(recordingTabIndicatorsState, previousState.recordingIndicators);
      store.set(recordingPlaybackStartingState, previousState.recordingStarting);
      store.set(executionSnapshotsState, previousState.executionSnapshots);
      configureHybridStorageBackend(restoreStorageBackend);
      restoreGlobals();
      dom.window.close();
    },
  };
}

function createSaveableIOProvider(
  overrides: Partial<
    Pick<
      SaveableIOProvider,
      | 'canSaveProjectDataNoPrompt'
      | 'saveProjectData'
      | 'saveProjectDataNoPrompt'
      | 'readPathAsString'
      | 'openFilePath'
      | 'loadProjectDataNoPrompt'
    >
  >,
): SaveableIOProvider {
  return {
    canSaveProjectDataNoPrompt: () => true,
    async loadGraphData() {},
    async loadProjectData() {},
    async loadRecordingData() {},
    async readFileAsBinary() {},
    async readFileAsString() {},
    async saveGraphData() {},
    async saveProjectData() {
      return 'project.rivet-project';
    },
    async saveProjectDataNoPrompt() {},
    async saveString() {},
    ...overrides,
  };
}

function installDomGlobals(dom: JSDOM): () => void {
  const previous = {
    React: (globalThis as typeof globalThis & { React?: typeof React }).React,
    document: globalThis.document,
    localStorage: globalThis.localStorage,
    navigator: globalThis.navigator,
    window: globalThis.window,
  };
  Object.defineProperties(globalThis, {
    React: { configurable: true, value: React },
    document: { configurable: true, value: dom.window.document },
    localStorage: { configurable: true, value: dom.window.localStorage },
    navigator: { configurable: true, value: dom.window.navigator },
    window: { configurable: true, value: dom.window },
  });
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

  return () => {
    Object.defineProperties(globalThis, {
      React: { configurable: true, value: previous.React },
      document: { configurable: true, value: previous.document },
      localStorage: { configurable: true, value: previous.localStorage },
      navigator: { configurable: true, value: previous.navigator },
      window: { configurable: true, value: previous.window },
    });
    delete (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT;
  };
}
