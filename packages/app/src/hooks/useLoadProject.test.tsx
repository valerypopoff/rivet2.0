import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { JSDOM } from 'jsdom';
import { createRoot } from 'react-dom/client';
import { act } from 'react-dom/test-utils';
import { Provider, createStore } from 'jotai';
import { toast } from 'react-toastify';
import { createEmptyEvaluationProjectData } from '@valerypopoff/rivet2-evaluations';
import {
  ExecutionRecorder,
  TextNodeImpl,
  getSubgraphProjectKey,
  type DataId,
  type GraphId,
  type GraphRunId,
  type RootRunId,
  type NodeId,
  type PortId,
  type ProcessId,
  type ProcessEvents,
  type GraphExecutionMetadata,
} from '@valerypopoff/rivet2-core';
import type { PathBasedIOProvider } from '../io/IOProvider.js';
import { ProvidersProvider, type ProjectActivationPolicy } from '../providers/ProvidersContext.js';
import { MemoryStaticDataStore } from '../providers/StaticDataStore.js';
import { ExecutorSessionProvider, createExecutorSessionRegistry } from '../providers/ExecutorSessionContext.js';
import { FakeWebSocket } from './executorSessionTestUtils.js';
import { captureDisplayAdmission, checkDisplayAdmission } from '../domain/execution/executionDisplayPolicy.js';
import { HostCallbacksProvider } from '../providers/HostCallbacksContext.js';
import { graphState } from '../state/graph.js';
import { selectedOpeningProjectTabIdState } from '../state/openingProjectTabs.js';
import {
  loadedProjectState,
  openedProjectSnapshotsState,
  projectDataState,
  projectDataUnsavedChangesState,
  projectState,
  projectsState,
  projectUnsavedChangesState,
  savedProjectContentDigestsState,
  projectContextState,
} from '../state/savedGraphs.js';
import { useWorkspaceHostDeleteProjectContext } from './workspaceHost/useWorkspaceHostProjectCleanup.js';
import {
  configureHybridStorageBackend,
  flushHybridStorageGroup,
  getWorkspaceRecoveryStorage,
  MemoryAsyncStorage,
} from '../state/storage.js';
import { createBlankProjectWithDefaultGraph } from '../utils/blankProject.js';
import { addOpenedProject } from '../utils/openedProjects.js';
import { useLoadProject } from './useLoadProject.js';
import { useProjectWorkspaceTarget } from './useProjectWorkspaceTarget.js';
import { useLoadRecording } from './useLoadRecording.js';
import {
  activateLoadedRecordingState,
  currentProjectLoadedRecordingState,
  isRecordingProjectState,
  loadedRecordingState,
  recordingPlaybackStartingState,
  recordingTabIndicatorsState,
  rebindLoadedRecordingPathState,
} from '../state/execution.js';
import { useWorkspaceTransitions } from './useWorkspaceTransitions.js';
import { fullscreenOutputNodeState, fullscreenOutputSelectionState } from '../state/fullscreenOutput.js';
import { useBundleExecutionRouting } from './useBundleExecutionRouting.js';
import { useLoadProjectWithFileBrowser } from './useLoadProjectWithFileBrowser.js';
import { useWorkspaceHostCloseProject } from './workspaceHost/useWorkspaceHostCloseProject.js';
import { useWorkspaceHostOpenProject } from './workspaceHost/useWorkspaceHostOpenProject.js';
import { useWorkspaceHostReplaceProjectSnapshot } from './workspaceHost/useWorkspaceHostReplaceProjectSnapshot.js';
import { projectBindingRegistryState } from '../state/projectBindings.js';
import { useWorkspaceHostOpeningTabs } from './workspaceHost/useWorkspaceHostOpeningTabs.js';
import { useWorkspaceHostProjectMetadata } from './workspaceHost/useWorkspaceHostProjectMetadata.js';
import { useSyncProjectDirtyState } from './useSyncProjectDirtyState.js';
import { useWorkspaceHostCleanBaseline } from './workspaceHost/useWorkspaceHostCleanBaseline.js';
import { useSetStaticData } from './useSetStaticData.js';
import { useLoadStaticData } from './useLoadStaticData.js';
import { runLatestProjectActivation } from '../utils/projectActivationCoordinator.js';
import { getOrCreateCodeEditorModel, clearCodeEditorModelCache } from '../utils/monaco/codeEditorModelCache.js';
import { markProjectClean } from '../utils/projectUnsavedChanges.js';
import { evaluationLibraryState } from '../state/evaluations.js';
import {
  createEmptyProjectExecutionSnapshot,
  graphStartTimeState,
  lastRunDataByNodeState,
  projectExecutionSnapshotsState,
} from '../state/dataFlow.js';

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

test('file-picker reopening an existing project activates it without importing saved data or clearing live edits', async () => {
  const fixture = await mount(async () => {
    throw new Error('Unexpected path load');
  });
  let commits = 0;
  fixture.io.loadProjectData = async (callback, options) => {
    assert.equal(options?.deferCommit, true);
    await callback({
      project: fixture.a,
      path: 'a.rivet-project',
      evaluation: {
        evaluationData: createEmptyEvaluationProjectData(),
        evaluationDatasets: [],
      },
      commit: async () => {
        commits++;
        return true;
      },
    });
  };
  try {
    await act(async () => fixture.openFile());
    assert.equal(commits, 0);
    assert.equal(fixture.store.get(graphState).metadata?.description, 'Unsaved live edit');
    assert.equal(fixture.store.get(projectUnsavedChangesState)[fixture.a.metadata.id], true);
  } finally {
    await fixture.cleanup();
  }
});

test('a file-picker result after a newer tab selection cannot import or open its project', async () => {
  const fixture = await mount(async () => {
    throw new Error('Unexpected path load');
  });
  const gate = deferred();
  let commits = 0;
  fixture.io.loadProjectData = async (callback) => {
    await gate.promise;
    await callback({
      project: createBlankProjectWithDefaultGraph(),
      path: 'new.rivet-project',
      evaluation: {
        evaluationData: createEmptyEvaluationProjectData(),
        evaluationDatasets: [],
      },
      commit: async () => {
        commits++;
        return true;
      },
    });
  };
  try {
    const opening = fixture.openFile();
    await act(async () => fixture.activate(fixture.info(fixture.a.metadata.id)));
    gate.resolve();
    await act(async () => opening);
    assert.equal(commits, 0);
    assert.equal(fixture.store.get(projectState).metadata.id, fixture.a.metadata.id);
    assert.equal(Object.keys(fixture.store.get(projectsState).openedProjects).length, 2);
  } finally {
    await fixture.cleanup();
  }
});

async function mount(
  load: PathBasedIOProvider['loadProjectDataNoPrompt'],
  projectActivation?: ProjectActivationPolicy,
  children?: React.ReactNode,
) {
  const dom = new JSDOM('<div id="root"></div>', { url: 'https://rivet.test/' });
  const keys = ['React', 'document', 'localStorage', 'navigator', 'window', 'IS_REACT_ACT_ENVIRONMENT'] as const;
  const previous = keys.map((key) => Object.getOwnPropertyDescriptor(globalThis, key));
  const values = [React, dom.window.document, dom.window.localStorage, dom.window.navigator, dom.window, true];
  keys.forEach((key, index) => Object.defineProperty(globalThis, key, { configurable: true, value: values[index] }));
  const storage = new MemoryAsyncStorage();
  const previousStorage = configureHybridStorageBackend(storage);
  const store = createStore();
  const a = createBlankProjectWithDefaultGraph();
  const b = createBlankProjectWithDefaultGraph();
  const aPath = 'a.rivet-project';
  const bPath = 'b.rivet-project';
  store.set(projectState, a);
  store.set(projectDataState, undefined);
  store.set(graphState, {
    ...a.graphs[a.metadata.mainGraphId as GraphId]!,
    metadata: {
      ...a.graphs[a.metadata.mainGraphId as GraphId]!.metadata!,
      description: 'Unsaved live edit',
    },
  });
  store.set(loadedProjectState, { loaded: true, path: aPath });
  store.set(
    projectsState,
    addOpenedProject(
      addOpenedProject({ openedProjects: {}, openedProjectsSortedIds: [] }, a, {
        fsPath: aPath,
      }),
      b,
      { fsPath: bPath },
    ),
  );
  store.set(openedProjectSnapshotsState, { [b.metadata.id]: { project: b, data: undefined } });
  store.set(savedProjectContentDigestsState, markProjectClean({}, { project: a }));
  store.set(projectUnsavedChangesState, {});
  const staticData = new MemoryStaticDataStore();
  const io: PathBasedIOProvider = {
    async loadGraphData() {},
    async loadProjectData() {},
    async loadRecordingData() {},
    async readFileAsBinary() {},
    async readFileAsString() {},
    async saveGraphData() {},
    async saveProjectData() {
      return undefined;
    },
    async saveProjectDataNoPrompt() {},
    async saveString() {},
    async openDirectory() {
      return null;
    },
    async openFilePath() {
      return '';
    },
    async readPathAsString() {
      return '';
    },
    async readPathAsBinary() {
      return new Uint8Array();
    },
    loadProjectDataNoPrompt: load,
  };
  let activate!: ReturnType<typeof useLoadProject>;
  let recordingActions!: ReturnType<typeof useLoadRecording>;
  let otherRecordingActions!: ReturnType<typeof useLoadRecording>;
  let transitions!: ReturnType<typeof useWorkspaceTransitions>;
  let routeBundle!: ReturnType<typeof useBundleExecutionRouting>;
  let openFile!: ReturnType<typeof useLoadProjectWithFileBrowser>;
  let closeProject!: ReturnType<typeof useWorkspaceHostCloseProject>;
  let deleteProjectContext!: ReturnType<typeof useWorkspaceHostDeleteProjectContext>;
  let open!: ReturnType<typeof useWorkspaceHostOpenProject>;
  let replaceSnapshot!: ReturnType<typeof useWorkspaceHostReplaceProjectSnapshot>;
  let opening!: ReturnType<typeof useWorkspaceHostOpeningTabs>;
  let metadata!: ReturnType<typeof useWorkspaceHostProjectMetadata>;
  let baseline!: ReturnType<typeof useWorkspaceHostCleanBaseline>;
  let setStaticData!: ReturnType<typeof useSetStaticData>;
  function StaticDataRecovery() {
    useLoadStaticData();
    return null;
  }
  const errors: unknown[] = [];
  function Harness() {
    activate = useLoadProject();
    recordingActions = useLoadRecording();
    otherRecordingActions = useLoadRecording();
    transitions = useWorkspaceTransitions();
    routeBundle = useBundleExecutionRouting();
    openFile = useLoadProjectWithFileBrowser();
    closeProject = useWorkspaceHostCloseProject();
    deleteProjectContext = useWorkspaceHostDeleteProjectContext();
    open = useWorkspaceHostOpenProject();
    replaceSnapshot = useWorkspaceHostReplaceProjectSnapshot(open.replaceCurrent);
    opening = useWorkspaceHostOpeningTabs(open.openProjectSnapshot);
    metadata = useWorkspaceHostProjectMetadata();
    baseline = useWorkspaceHostCleanBaseline();
    setStaticData = useSetStaticData();
    useSyncProjectDirtyState(true);
    return null;
  }
  const root = createRoot(dom.window.document.getElementById('root')!);
  const render = (recoverStaticData = false) =>
    root.render(
      <Provider store={store}>
        <ProvidersProvider providers={{ io, staticData, projectActivation }}>
          <HostCallbacksProvider callbacks={{ onOpenError: (event) => errors.push(event.error) }}>
            <ExecutorSessionProvider>
              <Harness />
              {children}
              {recoverStaticData && <StaticDataRecovery />}
            </ExecutorSessionProvider>
          </HostCallbacksProvider>
        </ProvidersProvider>
      </Provider>,
    );
  await act(async () => render());
  const restoreStaticData = () => act(async () => render(true));
  return {
    a,
    b,
    store,
    staticData,
    storage,
    errors,
    activate,
    get openNodeLibrary() {
      return transitions.switchToNodeLibrary;
    },
    get recordingActions() {
      return recordingActions;
    },
    get otherRecordingActions() {
      return otherRecordingActions;
    },
    get switchGraph() {
      return transitions.switchGraph;
    },
    routeBundle,
    startBundleRun: (rootRunId: string) =>
      routeBundle(a.metadata.id, 'start', {
        project: a,
        startGraph: a.graphs[a.metadata.mainGraphId!]!,
        inputs: {},
        contextValues: {},
        execution: {
          projectId: a.metadata.id,
          rootRunId: rootRunId as RootRunId,
          graphRunId: `${rootRunId}:entry` as GraphRunId,
          graphId: a.metadata.mainGraphId!,
        },
      }),
    openFile,
    io,
    closeProject,
    deleteProjectContext,
    open,
    replaceSnapshot,
    opening,
    metadata,
    baseline,
    restoreStaticData,
    get setStaticData() {
      return setStaticData;
    },
    info: (id: typeof a.metadata.id) => store.get(projectsState).openedProjects[id]!,
    async cleanup() {
      await act(async () => root.unmount());
      configureHybridStorageBackend(previousStorage);
      keys.forEach((key, index) => {
        const descriptor = previous[index];
        if (descriptor) Object.defineProperty(globalThis, key, descriptor);
        else Reflect.deleteProperty(globalThis, key);
      });
      dom.window.close();
    },
  };
}

function holdRecordingPicker(io: PathBasedIOProvider) {
  const picks: Array<{
    complete(data: { recorder: ExecutionRecorder; path: string }): void;
    fail(error: Error): void;
    cancel(): void;
  }> = [];
  io.loadRecordingData = (callback) =>
    new Promise<void>((resolve, reject) => {
      picks.push({
        complete(data) {
          callback(data);
          resolve();
        },
        fail: reject,
        cancel: resolve,
      });
    });
  return picks;
}

for (const replacement of ['snapshot', 'close/reopen', 'path'] as const) {
  test(`recording picker cannot attach to an owner after ${replacement} replacement`, async () => {
    const fixture = await mount(async (path) => ({
      project: path === 'a.rivet-project' ? fixture.a : fixture.b,
      evaluation,
    }));
    const picks = holdRecordingPicker(fixture.io);
    try {
      await act(async () => assert.equal(await fixture.activate(fixture.info(fixture.b.metadata.id)), true));
      const loading = fixture.recordingActions.loadRecording();
      await act(async () => assert.equal(await fixture.activate(fixture.info(fixture.a.metadata.id)), true));
      await act(async () => {
        if (replacement === 'close/reopen') {
          assert.equal(await fixture.closeProject(fixture.b.metadata.id), true);
          assert.equal(await fixture.open.openProjectSnapshot({ project: fixture.b, path: 'b.rivet-project' }), true);
        } else {
          assert.equal(
            await fixture.replaceSnapshot(fixture.b.metadata.id, {
              project: fixture.b,
              path: replacement === 'path' ? 'replacement.rivet-project' : 'b.rivet-project',
            }),
            true,
          );
        }
      });
      await act(async () => {
        picks[0]!.complete({ recorder: new ExecutionRecorder(), path: 'late.rivet-recording' });
        await loading;
      });
      assert.equal(fixture.store.get(loadedRecordingState), null);
    } finally {
      picks.forEach((pick) => pick.cancel());
      await fixture.cleanup();
    }
  });
}

test('recording picker preserves its owning tab across a switch and a verified path move', async () => {
  const fixture = await mount(async (path) => ({
    project: path === 'a.rivet-project' ? fixture.a : fixture.b,
    evaluation,
  }));
  const picks = holdRecordingPicker(fixture.io);
  try {
    await act(async () => assert.equal(await fixture.activate(fixture.info(fixture.b.metadata.id)), true));
    const loading = fixture.recordingActions.loadRecording();
    await act(async () => {
      assert.equal(await fixture.activate(fixture.info(fixture.a.metadata.id)), true);
      fixture.metadata.moveProjectPaths([{ from: 'b.rivet-project', to: 'moved-b.rivet-project' }]);
    });
    const recorder = new ExecutionRecorder();
    await act(async () => {
      picks[0]!.complete({ recorder, path: 'picked.rivet-recording' });
      await loading;
    });
    assert.equal(fixture.store.get(projectState).metadata.id, fixture.a.metadata.id);
    assert.deepEqual(fixture.store.get(loadedRecordingState), {
      recorder,
      path: 'picked.rivet-recording',
      projectId: fixture.b.metadata.id,
      projectPath: 'moved-b.rivet-project',
    });
  } finally {
    picks.forEach((pick) => pick.cancel());
    await fixture.cleanup();
  }
});

test('recording picker uses the owning tab path and temporarily replaces its open library', async () => {
  function Workspace() {
    return <output>{useProjectWorkspaceTarget()?.type}</output>;
  }
  const fixture = await mount(async () => assert.fail('Unexpected disk load'), undefined, <Workspace />);
  const target = () => document.querySelector('output')?.textContent;
  const picks = holdRecordingPicker(fixture.io);
  try {
    act(() => fixture.store.set(loadedProjectState, { loaded: true, path: 'stale.rivet-project' }));
    const loading = fixture.recordingActions.loadRecording();
    await act(async () => fixture.openNodeLibrary());
    assert.equal(target(), 'nodeLibrary');
    await act(async () => {
      picks[0]!.complete({ recorder: new ExecutionRecorder(), path: 'picked.rivet-recording' });
      await loading;
    });
    assert.equal(fixture.store.get(loadedRecordingState)?.projectPath, 'a.rivet-project');
    assert.equal(target(), 'graph');
    await act(async () => fixture.otherRecordingActions.unloadRecording());
    assert.equal(fixture.store.get(loadedRecordingState), null);
    assert.equal(target(), 'nodeLibrary');
  } finally {
    picks.forEach((pick) => pick.cancel());
    await fixture.cleanup();
  }
});

test('recording picker from an older menu command cannot replace a newer selection', async () => {
  const fixture = await mount(async () => assert.fail('Unexpected disk load'));
  const picks = holdRecordingPicker(fixture.io);
  try {
    const older = fixture.recordingActions.loadRecording();
    const newer = fixture.otherRecordingActions.loadRecording();
    const selected = new ExecutionRecorder();
    await act(async () => {
      picks[1]!.complete({ recorder: selected, path: 'newer.rivet-recording' });
      await newer;
      picks[0]!.complete({ recorder: new ExecutionRecorder(), path: 'older.rivet-recording' });
      await older;
    });
    assert.equal(fixture.store.get(loadedRecordingState)?.recorder, selected);
  } finally {
    picks.forEach((pick) => pick.cancel());
    await fixture.cleanup();
  }
});

test('recording picker cannot attach while its inactive owner is running', async () => {
  const fixture = await mount(async (path) => ({
    project: path === 'a.rivet-project' ? fixture.a : fixture.b,
    evaluation,
  }));
  const picks = holdRecordingPicker(fixture.io);
  try {
    await act(async () => assert.equal(await fixture.activate(fixture.info(fixture.b.metadata.id)), true));
    const loading = fixture.recordingActions.loadRecording();
    await act(async () => {
      assert.equal(await fixture.activate(fixture.info(fixture.a.metadata.id)), true);
      fixture.store.set(projectExecutionSnapshotsState, (snapshots) => ({
        ...snapshots,
        [fixture.b.metadata.id]: { ...createEmptyProjectExecutionSnapshot(), graphRunning: true },
      }));
      picks[0]!.complete({ recorder: new ExecutionRecorder(), path: 'late.rivet-recording' });
      await loading;
    });
    assert.equal(fixture.store.get(loadedRecordingState), null);
    assert.equal(fixture.store.get(projectExecutionSnapshotsState)[fixture.b.metadata.id]?.graphRunning, true);
  } finally {
    picks.forEach((pick) => pick.cancel());
    await fixture.cleanup();
  }
});

for (const owner of ['current', 'replaced', 'superseded'] as const) {
  test(`recording picker reports only current failures and preserves the selection (${owner})`, async (t) => {
    const fixture = await mount(async () => assert.fail('Unexpected disk load'));
    const picks = holdRecordingPicker(fixture.io);
    const notify = t.mock.method(toast, 'error', () => 'test-toast');
    const log = t.mock.method(console, 'error', () => {});
    try {
      const original = {
        recorder: new ExecutionRecorder(),
        path: 'original.rivet-recording',
        projectId: fixture.a.metadata.id,
        projectPath: 'a.rivet-project',
      };
      if (owner !== 'replaced') fixture.store.set(activateLoadedRecordingState, original);
      const loading = fixture.recordingActions.loadRecording();
      if (owner === 'replaced') {
        await act(async () =>
          assert.equal(
            await fixture.replaceSnapshot(fixture.a.metadata.id, { project: fixture.a, path: 'a.rivet-project' }),
            true,
          ),
        );
        assert.equal(fixture.store.get(loadedRecordingState), null);
      } else if (owner === 'superseded') {
        const newer = fixture.otherRecordingActions.loadRecording();
        await act(async () => {
          picks[1]!.complete({ recorder: new ExecutionRecorder(), path: 'newer.rivet-recording' });
          await newer;
        });
        assert.equal(fixture.store.get(loadedRecordingState)?.path, 'newer.rivet-recording');
      }
      const expected = fixture.store.get(loadedRecordingState);
      picks[0]!.fail(new Error(`Recording read failed for ${owner} owner`));
      await loading;
      assert.equal(fixture.store.get(loadedRecordingState), expected);
      assert.deepEqual(
        notify.mock.calls.map(({ arguments: args }) => args[0]),
        owner === 'current' ? ['Failed to load recording: Recording read failed for current owner'] : [],
      );
      assert.equal(log.mock.callCount(), owner === 'current' ? 1 : 0);
    } finally {
      picks.forEach((pick) => pick.cancel());
      await fixture.cleanup();
    }
  });
}

test('standalone recording survives cancellation of an older picker and clears on project replacement', async () => {
  const fixture = await mount(async () => assert.fail('Unexpected disk load'));
  const picks = holdRecordingPicker(fixture.io);
  try {
    act(() => fixture.store.set(projectsState, { openedProjects: {}, openedProjectsSortedIds: [] }));
    const older = fixture.recordingActions.loadRecording();
    const newer = fixture.otherRecordingActions.loadRecording();
    picks[0]!.cancel();
    await older;
    const recorder = new ExecutionRecorder();
    await act(async () => {
      picks[1]!.complete({ recorder, path: 'standalone.rivet-recording' });
      await newer;
    });
    assert.equal(fixture.store.get(loadedRecordingState)?.recorder, recorder);
    assert.equal(fixture.store.get(loadedRecordingState)?.projectPath, 'a.rivet-project');
    assert.equal(fixture.store.get(isRecordingProjectState), true);

    const replacement = createBlankProjectWithDefaultGraph();
    replacement.metadata.id = fixture.a.metadata.id;
    await act(async () =>
      assert.equal(await fixture.open.replaceCurrent({ project: replacement, path: 'a.rivet-project' }), true),
    );
    assert.equal(fixture.store.get(loadedRecordingState), null);
    assert.equal(fixture.store.get(isRecordingProjectState), false);
    assert.equal(fixture.store.get(recordingTabIndicatorsState)[fixture.a.metadata.id], undefined);
  } finally {
    picks.forEach((pick) => pick.cancel());
    await fixture.cleanup();
  }
});

test('unloading a recording cancels a pending replacement from another menu entry point', async () => {
  const fixture = await mount(async () => assert.fail('Unexpected disk load'));
  const picks = holdRecordingPicker(fixture.io);
  try {
    fixture.store.set(activateLoadedRecordingState, {
      recorder: new ExecutionRecorder(),
      path: 'original.rivet-recording',
      projectId: fixture.a.metadata.id,
      projectPath: 'a.rivet-project',
    });
    const loading = fixture.recordingActions.loadRecording();
    fixture.otherRecordingActions.unloadRecording();
    await act(async () => {
      picks[0]!.complete({ recorder: new ExecutionRecorder(), path: 'late.rivet-recording' });
      await loading;
    });
    assert.equal(fixture.store.get(loadedRecordingState), null);
  } finally {
    picks.forEach((pick) => pick.cancel());
    await fixture.cleanup();
  }
});

for (const owner of ['active', 'inactive'] as const) {
  for (const selected of ['replaced', 'neighbor'] as const) {
    test(`committed ${owner} project replacement clears only its own recording (${selected} selected)`, async () => {
      const fixture = await mount(async () => assert.fail('Replacement must not read disk'));
      try {
        const target = owner === 'active' ? fixture.a : fixture.b;
        const neighbor = owner === 'active' ? fixture.b : fixture.a;
        const recordingFor = (project: typeof target) => ({
          recorder: new ExecutionRecorder(),
          path: `${project.metadata.id}.rivet-recording`,
          projectId: project.metadata.id,
          projectPath: project === fixture.a ? 'a.rivet-project' : 'b.rivet-project',
        });
        const replacedRecording = recordingFor(target);
        const neighborRecording = recordingFor(neighbor);
        fixture.store.set(activateLoadedRecordingState, replacedRecording);
        fixture.store.set(activateLoadedRecordingState, neighborRecording);
        if (selected === 'replaced') fixture.store.set(activateLoadedRecordingState, replacedRecording);
        fixture.store.set(recordingPlaybackStartingState, true);
        const replacement = createBlankProjectWithDefaultGraph();
        replacement.metadata.id = target.metadata.id;
        await act(async () =>
          assert.equal(
            await fixture.replaceSnapshot(target.metadata.id, {
              project: replacement,
              path: replacedRecording.projectPath,
            }),
            true,
          ),
        );
        assert.equal(fixture.store.get(loadedRecordingState), selected === 'replaced' ? null : neighborRecording);
        assert.equal(fixture.store.get(recordingPlaybackStartingState), selected === 'neighbor');
        assert.equal(fixture.store.get(recordingTabIndicatorsState)[target.metadata.id], undefined);
        assert.ok(fixture.store.get(recordingTabIndicatorsState)[neighbor.metadata.id]);
        assert.equal(fixture.store.get(isRecordingProjectState), owner === 'inactive' && selected === 'neighbor');
        assert.equal(fixture.store.get(projectState).metadata.id, fixture.a.metadata.id);
      } finally {
        await fixture.cleanup();
      }
    });
  }
}

test('rejected and cancelled project replacements retain the recording and its indicators', async () => {
  const fixture = await mount(async (path) => ({
    project: path === 'a.rivet-project' ? fixture.a : fixture.b,
    evaluation,
  }));
  try {
    const recording = {
      recorder: new ExecutionRecorder(),
      path: 'selected.rivet-recording',
      projectId: fixture.a.metadata.id,
      projectPath: 'a.rivet-project',
    };
    fixture.store.set(activateLoadedRecordingState, recording);
    const indicators = fixture.store.get(recordingTabIndicatorsState);
    await act(async () =>
      assert.equal(
        await fixture.replaceSnapshot(fixture.a.metadata.id, {
          project: fixture.b,
          path: 'a.rivet-project',
        }),
        false,
      ),
    );
    assert.equal(fixture.store.get(currentProjectLoadedRecordingState), recording);
    const replacement = createBlankProjectWithDefaultGraph();
    replacement.metadata.id = fixture.a.metadata.id;
    await act(async () => {
      const cancelled = fixture.replaceSnapshot(fixture.a.metadata.id, {
        project: replacement,
        path: 'a.rivet-project',
      });
      const switchTab = fixture.activate(fixture.info(fixture.b.metadata.id));
      assert.deepEqual(await Promise.all([cancelled, switchTab]), [false, true]);
    });
    assert.equal(fixture.store.get(loadedRecordingState), recording);
    assert.equal(fixture.store.get(recordingTabIndicatorsState), indicators);
  } finally {
    await fixture.cleanup();
  }
});

test('tab switching and a verified move preserve an already loaded recording', async () => {
  const fixture = await mount(async (path) => ({
    project: path === 'b.rivet-project' ? fixture.b : fixture.a,
    evaluation,
  }));
  try {
    const recording = {
      recorder: new ExecutionRecorder(),
      path: 'selected.rivet-recording',
      projectId: fixture.a.metadata.id,
      projectPath: 'a.rivet-project',
    };
    fixture.store.set(activateLoadedRecordingState, recording);
    await act(async () => assert.equal(await fixture.activate(fixture.info(fixture.b.metadata.id)), true));
    assert.equal(fixture.store.get(loadedRecordingState), recording);
    assert.equal(fixture.store.get(isRecordingProjectState), false);
    await act(async () => {
      // The hosted move command updates both the tab metadata and its recording.
      fixture.metadata.moveProjectPaths([{ from: 'a.rivet-project', to: 'moved-a.rivet-project' }]);
      fixture.store.set(rebindLoadedRecordingPathState, {
        fromPath: 'a.rivet-project',
        toPath: 'moved-a.rivet-project',
      });
    });
    await act(async () => assert.equal(await fixture.activate(fixture.info(fixture.a.metadata.id)), true));
    assert.equal(fixture.store.get(currentProjectLoadedRecordingState)?.recorder, recording.recorder);
    assert.equal(fixture.store.get(currentProjectLoadedRecordingState)?.projectPath, 'moved-a.rivet-project');
    assert.equal(
      fixture.store.get(recordingTabIndicatorsState)[fixture.a.metadata.id]?.projectPath,
      'moved-a.rivet-project',
    );
  } finally {
    await fixture.cleanup();
  }
});

test('tab close retains context while explicit project deletion clears only its durable local context', async () => {
  const fixture = await mount(async () => {
    throw new Error('Snapshots should avoid disk reads');
  });
  const { store, a, b } = fixture;
  const aValue = { token: { value: { type: 'string', value: 'fixture-a' } } } as const;
  const bValue = { token: { value: { type: 'string', value: 'fixture-b' } } } as const;
  try {
    act(() => {
      store.set(projectContextState(a.metadata.id), aValue);
      store.set(projectContextState(b.metadata.id), bValue);
    });
    await act(async () => {
      assert.equal(await fixture.closeProject(b.metadata.id), true);
    });
    const afterClose = JSON.parse((await fixture.storage.getItem(getWorkspaceRecoveryStorage().key))!);
    assert.deepEqual(afterClose.groups.project[`projectContext__"${b.metadata.id}"`], bValue);
    const reopenedContext = projectContextState(b.metadata.id);
    const stopObserving = store.sub(reopenedContext, () => {});
    assert.deepEqual(store.get(reopenedContext), bValue, 'A fresh mounted context reads the retained close value');
    stopObserving();
    const checkpointKey = getWorkspaceRecoveryStorage().key;
    const durableBeforeFailure = await fixture.storage.getItem(checkpointKey);
    const persist = fixture.storage.setItem.bind(fixture.storage);
    try {
      fixture.storage.setItem = async () => {
        throw new Error('fixture context quota exceeded');
      };
      await act(async () =>
        assert.rejects(fixture.deleteProjectContext(b.metadata.id), /fixture context quota exceeded/),
      );
      assert.equal(
        await fixture.storage.getItem(checkpointKey),
        durableBeforeFailure,
        'A rejected flush must not pretend the old checkpoint changed',
      );
      assert.deepEqual(store.get(projectContextState(a.metadata.id)), aValue);
      assert.deepEqual(store.get(reopenedContext), {}, 'Deletion still clears its live value when persistence fails');
    } finally {
      fixture.storage.setItem = persist;
    }
    // Explicit retry commits the deletion without erasing another project's context.
    await act(async () => fixture.deleteProjectContext(b.metadata.id));
    const afterDelete = JSON.parse((await fixture.storage.getItem(getWorkspaceRecoveryStorage().key))!);
    assert.equal(Object.hasOwn(afterDelete.groups.project, `projectContext__"${b.metadata.id}"`), false);
    assert.deepEqual(afterDelete.groups.project[`projectContext__"${a.metadata.id}"`], aValue);
    assert.deepEqual(store.get(projectContextState(a.metadata.id)), aValue);
    assert.deepEqual(store.get(projectContextState(b.metadata.id)), {});
    const liveContext = projectContextState(a.metadata.id);
    await act(async () => fixture.deleteProjectContext(a.metadata.id));
    assert.deepEqual(store.get(liveContext), {}, 'Already-mounted context atoms must not retain deleted values');
    assert.deepEqual(store.get(projectContextState(a.metadata.id)), {}, 'Live context views are reset too');
  } finally {
    await fixture.cleanup();
  }
});

test('same-path inactive snapshot replacement commits a new binding without selecting the tab', async () => {
  const fixture = await mount(async () => {
    throw new Error('Replacement must not read IO');
  });
  try {
    const registry = fixture.store.get(projectBindingRegistryState);
    const a = registry.get(fixture.a.metadata.id)!;
    const b = registry.get(fixture.b.metadata.id)!;
    const replacement = structuredClone(fixture.b);
    replacement.metadata.description = 'Explicit remote reload';
    await act(async () => {
      assert.equal(
        await fixture.replaceSnapshot(fixture.b.metadata.id, { project: replacement, path: 'b.rivet-project' }),
        true,
      );
    });
    assert.notEqual(registry.get(fixture.b.metadata.id)!.token, b.token);
    assert.equal(registry.get(fixture.a.metadata.id), a);
    assert.equal(fixture.store.get(projectState).metadata.id, fixture.a.metadata.id);
    const current = registry.get(fixture.b.metadata.id)!;
    await act(async () => {
      assert.equal(
        await fixture.replaceSnapshot(fixture.b.metadata.id, { project: fixture.a, path: 'b.rivet-project' }),
        false,
      );
    });
    assert.equal(registry.get(fixture.b.metadata.id), current, 'rejected replacement cannot renew a binding');
  } finally {
    await fixture.cleanup();
  }
});

const evaluation = { evaluationData: createEmptyEvaluationProjectData(), evaluationDatasets: [] };

test('host activation policy supplies cached evaluations without replacing live snapshots or rereading saved data', async () => {
  const normalized: unknown[] = [];
  const fixture = await mount(
    async () => {
      throw new Error('Cached activation must not read IO');
    },
    {
      getEvaluation: () => evaluation,
      cacheEvaluation: () => assert.fail('A cache hit must not be imported again'),
      normalizeExecutorMode: (mode) => {
        normalized.push(mode);
        return { type: 'local', executor: 'browser' };
      },
    },
  );
  try {
    const snapshot = structuredClone(fixture.b);
    snapshot.metadata.description = 'Unsaved inactive content';
    await act(async () => {
      fixture.store.set(savedProjectContentDigestsState, (digests) =>
        markProjectClean(digests, { project: fixture.b }),
      );
      fixture.store.set(openedProjectSnapshotsState, {
        [fixture.b.metadata.id]: { project: snapshot, data: undefined },
      });
      assert.equal(
        await fixture.activate(fixture.store.get(projectsState).openedProjects[fixture.b.metadata.id]!),
        true,
      );
    });
    assert.equal(fixture.store.get(projectState).metadata.description, 'Unsaved inactive content');
    assert.equal(normalized.length, 1);
    assert.deepEqual(fixture.store.get(evaluationLibraryState).data, evaluation.evaluationData);
  } finally {
    await fixture.cleanup();
  }
});

test('a host evaluation-cache miss is filled from guarded IO without committing over an open snapshot', async () => {
  const cached: unknown[] = [];
  let commits = 0;
  const fixture = await mount(
    async () => ({
      project: fixture.b,
      evaluation,
      commit: async () => {
        commits++;
        return true;
      },
    }),
    {
      getEvaluation: () => undefined,
      cacheEvaluation: (info, value) => cached.push([info.projectId, info.fsPath, value]),
    },
  );
  try {
    await act(async () => {
      assert.equal(
        await fixture.activate(fixture.store.get(projectsState).openedProjects[fixture.b.metadata.id]!),
        true,
      );
    });
    assert.equal(commits, 0);
    assert.deepEqual(cached, [[fixture.b.metadata.id, 'b.rivet-project', evaluation]]);
    assert.equal(fixture.store.get(projectState).metadata.id, fixture.b.metadata.id);
  } finally {
    await fixture.cleanup();
  }
});

for (const change of ['snapshot replacement', 'bundle rebinding'] as const) {
  for (const outcome of ['loaded', 'failed'] as const) {
    test(`delayed host activation (${outcome}) is ignored after ${change}`, async () => {
      const started = deferred();
      const release = deferred();
      const cached: unknown[] = [];
      const fixture = await mount(
        async () => {
          started.resolve();
          await release.promise;
          if (outcome === 'failed') throw new Error('Obsolete read failed');
          return { project: fixture.b, evaluation };
        },
        {
          getEvaluation: () => undefined,
          cacheEvaluation: (_info, value) => cached.push(value),
        },
      );
      try {
        let activation!: Promise<boolean>;
        await act(async () => {
          activation = fixture.activate(fixture.store.get(projectsState).openedProjects[fixture.b.metadata.id]!);
          await started.promise;
        });
        await act(async () => {
          if (change === 'snapshot replacement') {
            const replacement = structuredClone(fixture.b);
            replacement.metadata.description = 'New authoritative snapshot';
            assert.equal(
              await fixture.replaceSnapshot(fixture.b.metadata.id, { project: replacement, path: 'b.rivet-project' }),
              true,
            );
          } else {
            fixture.store.set(projectsState, (state) => ({
              ...state,
              openedProjects: {
                ...state.openedProjects,
                [fixture.b.metadata.id]: {
                  ...state.openedProjects[fixture.b.metadata.id]!,
                  hostedBundleKey: 'server:new-bundle',
                },
              },
            }));
          }
        });
        release.resolve();
        await act(async () => assert.equal(await activation, false));
        assert.deepEqual(cached, []);
        assert.deepEqual(fixture.errors, []);
        assert.equal(fixture.store.get(projectState).metadata.id, fixture.a.metadata.id);
        if (change === 'snapshot replacement') {
          assert.equal(
            fixture.store.get(openedProjectSnapshotsState)[fixture.b.metadata.id]!.project.metadata.description,
            'New authoritative snapshot',
          );
        }
      } finally {
        release.resolve();
        await fixture.cleanup();
      }
    });
  }
}

test('reopening an existing bundle member retains membership without importing over live data', async () => {
  for (const entry of ['active', 'inactive'] as const) {
    const fixture = await mount(async (path, options) => {
      assert.equal(path, 'b.rivet-project');
      assert.equal(options?.bundleManifestPath, 'rivet-bundle.json');
      return { project: fixture.b, evaluation };
    });
    const project = entry === 'active' ? fixture.a : fixture.b;
    let imports = 0;
    fixture.io.loadProjectData = async (callback) => {
      await callback({
        project,
        path: entry === 'active' ? 'a.rivet-project' : 'b.rivet-project',
        bundleManifestPath: 'rivet-bundle.json',
        evaluation,
        commit: async () => {
          imports++;
          return true;
        },
      });
    };
    try {
      await act(async () => fixture.openFile());
      assert.equal(fixture.store.get(projectState).metadata.id, project.metadata.id);
      assert.equal(fixture.info(project.metadata.id).bundleManifestPath, 'rivet-bundle.json');
      assert.equal(imports, 0, 'reopening a member must not re-import its datasets');
      assert.equal(fixture.errors.length, 0);
      if (entry === 'active') {
        assert.equal(fixture.store.get(graphState).metadata?.description, 'Unsaved live edit');
        assert.equal(fixture.store.get(projectUnsavedChangesState)[project.metadata.id], true);
      }
    } finally {
      await fixture.cleanup();
    }
  }
});

test('bundle tab activation uses its remembered manifest when loading a missing saved baseline', async () => {
  let reads = 0;
  const fixture = await mount(async (path, options) => {
    reads++;
    assert.equal(path, 'b.rivet-project');
    assert.equal(options?.bundleManifestPath, 'rivet-bundle.json');
    return { project: fixture.b, evaluation };
  });
  try {
    await act(async () => {
      fixture.store.set(projectsState, (previous) => ({
        ...previous,
        openedProjects: {
          ...previous.openedProjects,
          [fixture.b.metadata.id]: {
            ...previous.openedProjects[fixture.b.metadata.id]!,
            bundleManifestPath: 'rivet-bundle.json',
          },
        },
      }));
      assert.equal(await fixture.activate(fixture.info(fixture.b.metadata.id)), true);
    });
    assert.equal(reads, 1);
    assert.equal(fixture.info(fixture.b.metadata.id).bundleManifestPath, 'rivet-bundle.json');
  } finally {
    await fixture.cleanup();
  }
});

test('rebinding a tab during baseline recovery discards the old bundle read', async () => {
  const started = deferred();
  const gate = deferred();
  let imports = 0;
  const fixture = await mount(async () => {
    started.resolve();
    await gate.promise;
    return {
      project: fixture.b,
      evaluation,
      commit: async () => {
        imports++;
        return true;
      },
    };
  });
  try {
    await act(async () => {
      const pending = fixture.activate(fixture.info(fixture.b.metadata.id));
      await started.promise;
      fixture.store.set(projectsState, (previous) => ({
        ...previous,
        openedProjects: {
          ...previous.openedProjects,
          [fixture.b.metadata.id]: {
            ...previous.openedProjects[fixture.b.metadata.id]!,
            bundleManifestPath: 'new/rivet-bundle.json',
          },
        },
      }));
      gate.resolve();
      assert.equal(await pending, false);
    });
    assert.equal(fixture.store.get(projectState).metadata.id, fixture.a.metadata.id);
    assert.equal(fixture.store.get(savedProjectContentDigestsState)[fixture.b.metadata.id], undefined);
    assert.equal(imports, 0);
  } finally {
    gate.resolve();
    await fixture.cleanup();
  }
});

for (const membership of ['desktop', 'hosted'] as const)
  test(`${membership} bundle results follow real tab activation without taking run ownership`, async () => {
    const fixture = await mount(async () => {
      throw new Error('Unexpected read');
    });
    try {
      const node = TextNodeImpl.create();
      node.id = 'shared-node' as NodeId;
      fixture.b.graphs[fixture.b.metadata.mainGraphId!]!.nodes.push(node);
      await act(async () => {
        await fixture.baseline.markProjectClean(fixture.b.metadata.id, { project: fixture.b });
        fixture.store.set(projectsState, (state) => ({
          ...state,
          openedProjects: Object.fromEntries(
            Object.entries(state.openedProjects).map(([id, info]) => [
              id,
              {
                ...info,
                ...(membership === 'desktop'
                  ? { bundleManifestPath: 'rivet-bundle.json' }
                  : { hostedBundleKey: 'server:bundle' }),
              },
            ]),
          ),
        }));
      });
      const graph = fixture.b.graphs[fixture.b.metadata.mainGraphId!]!;
      const execution: GraphExecutionMetadata = {
        projectId: fixture.b.metadata.id,
        graphId: graph.metadata!.id!,
        rootRunId: 'root-run' as RootRunId,
        graphRunId: 'child-run' as GraphRunId,
        parentGraphRunId: 'root-run:entry' as GraphRunId,
        projectScope: getSubgraphProjectKey({ projectId: fixture.b.metadata.id, version: 'latest' }),
      };
      const data: ProcessEvents['nodeFinish'] = {
        node,
        processId: 'process' as ProcessId,
        execution,
        outputs: { ['output' as PortId]: { type: 'string', value: 'inactive' } },
      };
      await act(async () => {
        fixture.startBundleRun(execution.rootRunId);
        fixture.routeBundle(fixture.a.metadata.id, 'graphStart', { graph, inputs: {}, execution });
        fixture.routeBundle(fixture.a.metadata.id, 'nodeFinish', data);
      });
      const inactive = fixture.store.get(projectExecutionSnapshotsState)[fixture.b.metadata.id]!;
      assert.equal(inactive.graphRunning, false, 'display is not an independent root');
      assert.equal(inactive.lastRunDataByNode[node.id]![0]!.parentGraphRunId, undefined);
      assert.deepEqual(inactive.lastRunDataByNode[node.id]![0]!.data.outputData?.['output' as PortId], {
        type: 'string',
        storage: 'inline',
        value: 'inactive',
      });
      assert.equal(fixture.store.get(lastRunDataByNodeState)[node.id], undefined, 'source remains isolated');
      await act(async () => assert.equal(await fixture.activate(fixture.info(fixture.b.metadata.id)), true));
      await act(async () =>
        fixture.routeBundle(fixture.a.metadata.id, 'nodeFinish', {
          ...data,
          outputs: { ['output' as PortId]: { type: 'string', value: 'active' } },
        }),
      );
      assert.deepEqual(fixture.store.get(lastRunDataByNodeState)[node.id]![0]!.data.outputData?.['output' as PortId], {
        type: 'string',
        storage: 'inline',
        value: 'active',
      });
      await act(async () => assert.equal(await fixture.activate(fixture.info(fixture.a.metadata.id)), true));
      assert.equal(fixture.store.get(graphState).metadata?.description, 'Unsaved live edit');
      assert.equal(fixture.store.get(lastRunDataByNodeState)[node.id], undefined);
    } finally {
      await fixture.cleanup();
    }
  });

test('manifest opening adds every missing tab, selects root and preserves existing edits and baselines', async () => {
  const child = createBlankProjectWithDefaultGraph();
  const childEvaluation = {
    ...evaluation,
    evaluationDatasets: [{ id: 'child-dataset', name: 'Child', fields: [], cases: [] }],
  };
  const fixture = await mount(async () => {
    throw new Error('Unexpected read');
  });
  let skipped: ReadonlySet<typeof child.metadata.id> | undefined;
  const root = createBlankProjectWithDefaultGraph();
  fixture.io.loadProjectDataNoPrompt = async () => ({
    path: 'root.rivet-project',
    project: root,
    evaluation,
    bundleManifestPath: 'rivet-bundle.json',
    bundleProjects: [
      { project: root, path: 'root.rivet-project', evaluation },
      { project: fixture.a, path: 'a.rivet-project', evaluation },
      { project: child, path: 'child.rivet-project', evaluation: childEvaluation },
    ],
    commit: async (_isCurrent, skip) => {
      skipped = skip;
      return true;
    },
  });
  try {
    await act(async () => assert.equal(await fixture.open.openProjectPath('rivet-bundle.json'), true));
    assert.equal(fixture.store.get(projectState).metadata.id, root.metadata.id);
    assert.equal(fixture.store.get(projectsState).openedProjectsSortedIds.length, 4);
    assert.equal(fixture.info(child.metadata.id).bundleManifestPath, 'rivet-bundle.json');
    assert.ok(fixture.store.get(savedProjectContentDigestsState)[child.metadata.id]);
    assert.ok(fixture.store.get(evaluationLibraryState).migratedLegacyProjectIds.includes(child.metadata.id));
    assert.ok(fixture.store.get(evaluationLibraryState).datasets.some((dataset) => dataset.name === 'Child'));
    assert.ok(skipped!.has(fixture.a.metadata.id));
    assert.equal(
      fixture.store.get(openedProjectSnapshotsState)[fixture.a.metadata.id]!.project.graphs[
        fixture.a.metadata.mainGraphId!
      ]!.metadata!.description,
      'Unsaved live edit',
    );
    await act(async () => assert.equal(await fixture.activate(fixture.info(fixture.a.metadata.id)), true));
    assert.equal(fixture.store.get(graphState).metadata?.description, 'Unsaved live edit');
    assert.equal(fixture.store.get(projectUnsavedChangesState)[fixture.a.metadata.id], true);
  } finally {
    await fixture.cleanup();
  }
});

test('manifest reopening an already active root uses one activation intent and preserves live edits', async () => {
  const fixture = await mount(async () => {
    throw new Error('Unexpected read');
  });
  const child = createBlankProjectWithDefaultGraph();
  fixture.store.set(selectedOpeningProjectTabIdState, 'loading-tab');
  fixture.io.loadProjectDataNoPrompt = async () => ({
    project: fixture.a,
    path: 'a.rivet-project',
    evaluation,
    bundleManifestPath: 'rivet-bundle.json',
    bundleProjects: [
      { project: fixture.a, path: 'a.rivet-project', evaluation },
      { project: child, path: 'child.rivet-project', evaluation },
    ],
    commit: async (isCurrent, skip) => {
      assert.ok(skip?.has(fixture.a.metadata.id));
      return isCurrent();
    },
  });
  try {
    await act(async () => assert.equal(await fixture.open.openProjectPath('rivet-bundle.json'), true));
    assert.equal(fixture.store.get(projectState).metadata.id, fixture.a.metadata.id);
    assert.equal(fixture.store.get(graphState).metadata?.description, 'Unsaved live edit');
    assert.equal(fixture.store.get(projectsState).openedProjectsSortedIds.length, 3);
    assert.equal(fixture.info(child.metadata.id).bundleManifestPath, 'rivet-bundle.json');
    assert.equal(fixture.store.get(selectedOpeningProjectTabIdState), undefined);
  } finally {
    await fixture.cleanup();
  }
});

test('superseding an inactive bundle root activation cannot add its dependency tabs later', async () => {
  const fixture = await mount(async () => {
    throw new Error('Unexpected read');
  });
  const child = createBlankProjectWithDefaultGraph();
  const started = deferred(),
    gate = deferred();
  fixture.io.loadProjectDataNoPrompt = async (path) => {
    if (path === 'b.rivet-project') {
      started.resolve();
      await gate.promise;
      return { project: fixture.b, evaluation };
    }
    return {
      project: fixture.b,
      path: 'b.rivet-project',
      evaluation,
      bundleManifestPath: 'rivet-bundle.json',
      bundleProjects: [
        { project: fixture.b, path: 'b.rivet-project', evaluation },
        { project: child, path: 'child.rivet-project', evaluation },
      ],
      commit: async (isCurrent) => isCurrent(),
    };
  };
  try {
    await act(async () => {
      const pending = fixture.open.openProjectPath('rivet-bundle.json');
      await started.promise;
      assert.equal(await fixture.activate(fixture.info(fixture.a.metadata.id)), true);
      gate.resolve();
      assert.equal(await pending, false);
    });
    assert.equal(fixture.store.get(projectState).metadata.id, fixture.a.metadata.id);
    assert.equal(fixture.store.get(projectsState).openedProjects[child.metadata.id], undefined);
    assert.equal(fixture.info(fixture.b.metadata.id).bundleManifestPath, undefined);
  } finally {
    gate.resolve();
    await fixture.cleanup();
  }
});

test('closing, moving or rebinding a bundle member during import prevents late workspace registration', async () => {
  for (const change of ['close', 'move', 'rebind'] as const) {
    const fixture = await mount(async () => {
      throw new Error('Unexpected read');
    });
    const root = createBlankProjectWithDefaultGraph();
    const started = deferred(),
      gate = deferred();
    fixture.io.loadProjectDataNoPrompt = async () => ({
      project: root,
      path: 'root.rivet-project',
      evaluation,
      bundleManifestPath: 'rivet-bundle.json',
      bundleProjects: [
        { project: root, path: 'root.rivet-project', evaluation },
        { project: fixture.b, path: 'b.rivet-project', evaluation },
      ],
      commit: async (isCurrent) => {
        started.resolve();
        await gate.promise;
        return isCurrent();
      },
    });
    try {
      await act(async () => {
        const pending = fixture.open.openProjectPath('rivet-bundle.json');
        await started.promise;
        fixture.store.set(projectsState, (previous) => {
          const openedProjects = { ...previous.openedProjects };
          if (change === 'close') delete openedProjects[fixture.b.metadata.id];
          else
            openedProjects[fixture.b.metadata.id] = {
              ...openedProjects[fixture.b.metadata.id]!,
              ...(change === 'move'
                ? { fsPath: 'moved.rivet-project' }
                : { bundleManifestPath: 'other/rivet-bundle.json' }),
            };
          return {
            ...previous,
            openedProjects,
            openedProjectsSortedIds: previous.openedProjectsSortedIds.filter(
              (id) => change !== 'close' || id !== fixture.b.metadata.id,
            ),
          };
        });
        gate.resolve();
        assert.equal(await pending, false);
      });
      assert.equal(fixture.store.get(projectState).metadata.id, fixture.a.metadata.id);
      assert.equal(fixture.store.get(projectsState).openedProjects[root.metadata.id], undefined);
      assert.equal(fixture.info(fixture.a.metadata.id).bundleManifestPath, undefined);
    } finally {
      gate.resolve();
      await fixture.cleanup();
    }
  }
});

test('conflicting bundle identity rejects the complete workspace before importing any datasets', async () => {
  const fixture = await mount(async () => {
    throw new Error('Unexpected read');
  });
  const root = createBlankProjectWithDefaultGraph();
  let imports = 0;
  fixture.io.loadProjectDataNoPrompt = async () => ({
    project: root,
    path: 'root.rivet-project',
    evaluation,
    bundleManifestPath: 'rivet-bundle.json',
    bundleProjects: [
      { project: root, path: 'root.rivet-project', evaluation },
      { project: fixture.a, path: 'different/a.rivet-project', evaluation },
    ],
    commit: async () => {
      imports++;
      return true;
    },
  });
  try {
    await act(async () => assert.equal(await fixture.open.openProjectPath('rivet-bundle.json'), false));
    assert.equal(imports, 0);
    assert.equal(fixture.store.get(projectsState).openedProjectsSortedIds.length, 2);
    assert.equal(fixture.store.get(projectState).metadata.id, fixture.a.metadata.id);
    assert.equal(fixture.errors.length, 1);
  } finally {
    await fixture.cleanup();
  }
});

test('selecting the active tab cancels delayed restore and keeps its live edits', async () => {
  const started = deferred();
  const gate = deferred();
  const fixture = await mount(async () => {
    started.resolve();
    await gate.promise;
    return { project: fixture.b, evaluation };
  });
  try {
    await act(async () => {
      const pending = fixture.activate(fixture.info(fixture.b.metadata.id));
      await started.promise;
      const latest = fixture.activate(fixture.info(fixture.a.metadata.id));
      gate.resolve();
      assert.deepEqual(await Promise.all([pending, latest]), [false, true]);
    });
    assert.equal(fixture.store.get(projectState).metadata.id, fixture.a.metadata.id);
    assert.equal(fixture.store.get(graphState).metadata?.description, 'Unsaved live edit');
    assert.equal(fixture.store.get(loadedProjectState).path, 'a.rivet-project');
  } finally {
    await fixture.cleanup();
  }
});

test('closing the current tab does not override a newer selection or clear its execution state', async () => {
  const gate = deferred();
  const started = deferred();
  const c = createBlankProjectWithDefaultGraph();
  const loads: string[] = [];
  const fixture = await mount(async (path) => {
    loads.push(path);
    if (path === 'b.rivet-project') {
      started.resolve();
      await gate.promise;
      return { project: fixture.b, evaluation };
    }
    return { project: c, evaluation };
  });
  try {
    await act(async () => {
      fixture.store.set(
        projectsState,
        addOpenedProject(fixture.store.get(projectsState), c, { fsPath: 'c.rivet-project' }),
      );
      fixture.store.set(openedProjectSnapshotsState, (snapshots) => ({
        ...snapshots,
        [c.metadata.id]: { project: c },
      }));
      fixture.store.set(projectExecutionSnapshotsState, {
        [c.metadata.id]: {
          ...createEmptyProjectExecutionSnapshot(),
          graphStartTime: 12345,
        },
      });
      const closing = fixture.closeProject(fixture.a.metadata.id);
      await started.promise;
      const selection = fixture.activate(fixture.info(c.metadata.id));
      gate.resolve();
      assert.deepEqual(await Promise.all([closing, selection]), [true, true]);
    });
    assert.equal(fixture.store.get(projectState).metadata.id, c.metadata.id);
    assert.equal(fixture.store.get(graphStartTimeState), 12345);
    assert.equal(fixture.store.get(projectsState).openedProjects[fixture.a.metadata.id], undefined);
    assert.deepEqual(loads, ['b.rivet-project', 'c.rivet-project']);
  } finally {
    await fixture.cleanup();
  }
});

test('a closed target or changed path cannot be revived by delayed IO', async () => {
  for (const change of ['close', 'move']) {
    const gate = deferred();
    const started = deferred();
    const fixture = await mount(async () => {
      started.resolve();
      await gate.promise;
      return { project: fixture.b, evaluation };
    });
    try {
      await act(async () => {
        const pending = fixture.activate(fixture.info(fixture.b.metadata.id));
        await started.promise;
        const projects = fixture.store.get(projectsState);
        const openedProjects = { ...projects.openedProjects };
        if (change === 'close') delete openedProjects[fixture.b.metadata.id];
        else
          openedProjects[fixture.b.metadata.id] = {
            ...openedProjects[fixture.b.metadata.id]!,
            fsPath: 'moved.rivet-project',
          };
        fixture.store.set(projectsState, { ...projects, openedProjects });
        gate.resolve();
        assert.equal(await pending, false);
      });
      assert.equal(fixture.store.get(projectState).metadata.id, fixture.a.metadata.id);
    } finally {
      await fixture.cleanup();
    }
  }
});

test('closing or moving a target during its deferred import prevents final activation', async () => {
  for (const change of ['close', 'move']) {
    const started = deferred();
    const gate = deferred();
    let committed = false;
    const fixture = await mount(async () => ({
      project: fixture.b,
      evaluation,
      commit: async (isCurrent) => {
        started.resolve();
        await gate.promise;
        committed = isCurrent();
        return committed;
      },
    }));
    try {
      fixture.store.set(openedProjectSnapshotsState, {});
      await act(async () => {
        const pending = fixture.activate(fixture.info(fixture.b.metadata.id));
        await started.promise;
        fixture.store.set(projectsState, (projects) => {
          const openedProjects = { ...projects.openedProjects };
          if (change === 'close') delete openedProjects[fixture.b.metadata.id];
          else
            openedProjects[fixture.b.metadata.id] = {
              ...openedProjects[fixture.b.metadata.id]!,
              fsPath: 'moved.rivet-project',
            };
          return { ...projects, openedProjects };
        });
        gate.resolve();
        assert.equal(await pending, false);
      });
      assert.equal(committed, false);
      assert.equal(fixture.store.get(projectState).metadata.id, fixture.a.metadata.id);
      assert.equal(fixture.store.get(savedProjectContentDigestsState)[fixture.b.metadata.id], undefined);
    } finally {
      await fixture.cleanup();
    }
  }
});

test('restoring a snapshot can read a missing baseline without importing saved datasets or revisions', async () => {
  let imports = 0;
  let reads = 0;
  const fixture = await mount(async () => {
    reads++;
    return {
      project: fixture.b,
      evaluation,
      commit: async () => {
        imports++;
        return true;
      },
    };
  });
  try {
    const edited = structuredClone(fixture.b);
    edited.metadata.description = 'Recovered unsaved edit';
    fixture.store.set(openedProjectSnapshotsState, { [fixture.b.metadata.id]: { project: edited } });
    await act(async () => assert.equal(await fixture.activate(fixture.info(fixture.b.metadata.id)), true));
    assert.equal(imports, 0);
    assert.equal(fixture.store.get(projectState).metadata.description, 'Recovered unsaved edit');
    assert.equal(fixture.store.get(projectUnsavedChangesState)[fixture.b.metadata.id], true);
    await act(async () => {
      await fixture.activate(fixture.info(fixture.a.metadata.id));
      await fixture.activate(fixture.info(fixture.b.metadata.id));
    });
    assert.equal(reads, 1, 'verified native tab snapshots need no repeated disk read');
    assert.equal(imports, 0);
  } finally {
    await fixture.cleanup();
  }
});

test('reselecting the closing tab cancels its pending close and preserves live edits', async () => {
  const gate = deferred();
  const started = deferred();
  const fixture = await mount(async () => {
    started.resolve();
    await gate.promise;
    return { project: fixture.b, evaluation };
  });
  try {
    await act(async () => {
      const closing = fixture.closeProject(fixture.a.metadata.id);
      await started.promise;
      const selection = fixture.activate(fixture.info(fixture.a.metadata.id));
      gate.resolve();
      assert.deepEqual(await Promise.all([closing, selection]), [false, true]);
    });
    assert.ok(fixture.store.get(projectsState).openedProjects[fixture.a.metadata.id]);
    assert.equal(fixture.store.get(projectState).metadata.id, fixture.a.metadata.id);
    assert.equal(fixture.store.get(graphState).metadata?.description, 'Unsaved live edit');
  } finally {
    await fixture.cleanup();
  }
});

test('a genuine close fallback IO failure still tries the next recoverable tab', async () => {
  const c = createBlankProjectWithDefaultGraph();
  const loads: string[] = [];
  const fixture = await mount(async (path) => {
    loads.push(path);
    if (path === 'b.rivet-project') throw new Error('Unreadable replacement');
    return { project: c, evaluation };
  });
  try {
    await act(async () => {
      fixture.store.set(
        projectsState,
        addOpenedProject(fixture.store.get(projectsState), c, { fsPath: 'c.rivet-project' }),
      );
      assert.equal(await fixture.closeProject(fixture.a.metadata.id), true);
    });
    assert.equal(fixture.store.get(projectState).metadata.id, c.metadata.id);
    assert.deepEqual(loads, ['b.rivet-project', 'c.rivet-project']);
    assert.equal(fixture.errors.length, 1);
  } finally {
    await fixture.cleanup();
  }
});

test('queued activation reads current tab metadata rather than an obsolete path', async () => {
  const gate = deferred();
  const started = deferred();
  const c = createBlankProjectWithDefaultGraph();
  const loads: string[] = [];
  const fixture = await mount(async (path) => {
    loads.push(path);
    if (path === 'c.rivet-project') {
      started.resolve();
      await gate.promise;
      return { project: c, evaluation };
    }
    return { project: fixture.b, evaluation };
  });
  try {
    await act(async () => {
      fixture.store.set(
        projectsState,
        addOpenedProject(fixture.store.get(projectsState), c, { fsPath: 'c.rivet-project' }),
      );
      const blocked = fixture.activate(fixture.info(c.metadata.id));
      await started.promise;
      const selection = fixture.activate(fixture.info(fixture.b.metadata.id));
      fixture.store.set(projectsState, (projects) => ({
        ...projects,
        openedProjects: {
          ...projects.openedProjects,
          [fixture.b.metadata.id]: {
            ...projects.openedProjects[fixture.b.metadata.id]!,
            fsPath: 'moved-b.rivet-project',
          },
        },
      }));
      gate.resolve();
      assert.deepEqual(await Promise.all([blocked, selection]), [false, true]);
    });
    assert.deepEqual(loads, ['c.rivet-project', 'moved-b.rivet-project']);
    assert.equal(fixture.store.get(loadedProjectState).path, 'moved-b.rivet-project');
  } finally {
    await fixture.cleanup();
  }
});

test('reused disk path fails identity validation instead of mixing project and Evaluation data', async () => {
  const fixture = await mount(async () => ({ project: fixture.a, evaluation }));
  try {
    await act(async () => assert.equal(await fixture.activate(fixture.info(fixture.b.metadata.id)), false));
    assert.equal(fixture.errors.length, 1);
    assert.equal(fixture.store.get(projectState).metadata.id, fixture.a.metadata.id);
  } finally {
    await fixture.cleanup();
  }
});

test('restoring an edited snapshot does not resurrect deleted static data or miss newer edits', async () => {
  const gate = deferred();
  const started = deferred();
  const fixture = await mount(async () => {
    started.resolve();
    await gate.promise;
    return { project: { ...fixture.b, data: { old: 'deleted' } }, evaluation };
  });
  try {
    await act(async () => {
      const pending = fixture.activate(fixture.info(fixture.b.metadata.id));
      await started.promise;
      const liveGraph = fixture.store.get(graphState);
      fixture.store.set(graphState, {
        ...liveGraph,
        metadata: { ...liveGraph.metadata!, description: 'Edited during IO' },
      });
      fixture.store.set(openedProjectSnapshotsState, {
        [fixture.b.metadata.id]: {
          project: { ...fixture.b, metadata: { ...fixture.b.metadata, description: 'Newer snapshot' } },
          data: undefined,
        },
      });
      gate.resolve();
      assert.equal(await pending, true);
    });
    assert.equal(fixture.store.get(projectState).metadata.description, 'Newer snapshot');
    assert.deepEqual(fixture.store.get(projectDataState), {});
    assert.deepEqual(await fixture.staticData.getAll(), []);
    assert.equal(
      fixture.store.get(openedProjectSnapshotsState)[fixture.a.metadata.id]?.project.graphs[
        fixture.a.metadata.mainGraphId as GraphId
      ]?.metadata?.description,
      'Edited during IO',
    );
  } finally {
    await fixture.cleanup();
  }
});

test('path metadata changes with project identity and cannot overwrite a move during hydration', async () => {
  const started = deferred();
  const gate = deferred();
  const fixture = await mount(async () => ({ project: fixture.b, evaluation }));
  const clear = fixture.staticData.clear.bind(fixture.staticData);
  fixture.staticData.clear = async () => {
    started.resolve();
    await gate.promise;
    await clear();
  };
  try {
    await act(async () => {
      const selection = fixture.activate(fixture.info(fixture.b.metadata.id));
      await started.promise;
      assert.equal(fixture.store.get(projectState).metadata.id, fixture.b.metadata.id);
      assert.equal(fixture.store.get(loadedProjectState).path, 'b.rivet-project');
      fixture.store.set(loadedProjectState, { loaded: true, path: 'moved-b.rivet-project' });
      fixture.store.set(projectsState, (projects) => ({
        ...projects,
        openedProjects: {
          ...projects.openedProjects,
          [fixture.b.metadata.id]: {
            ...projects.openedProjects[fixture.b.metadata.id]!,
            fsPath: 'moved-b.rivet-project',
          },
        },
      }));
      gate.resolve();
      assert.equal(await selection, true);
    });
    assert.equal(fixture.store.get(loadedProjectState).path, 'moved-b.rivet-project');
  } finally {
    gate.resolve();
    await fixture.cleanup();
  }
});

test('a fresh snapshot open supersedes a delayed tab activation through the same queue', async () => {
  const started = deferred();
  const gate = deferred();
  const c = createBlankProjectWithDefaultGraph();
  const fixture = await mount(async () => {
    started.resolve();
    await gate.promise;
    return { project: fixture.b, evaluation };
  });
  try {
    await act(async () => {
      const oldSelection = fixture.activate(fixture.info(fixture.b.metadata.id));
      await started.promise;
      const newSelection = fixture.open.openProjectSnapshot({ project: c, path: 'c.rivet-project' });
      gate.resolve();
      assert.deepEqual(await Promise.all([oldSelection, newSelection]), [false, true]);
    });
    assert.equal(fixture.store.get(projectState).metadata.id, c.metadata.id);
    assert.equal(fixture.info(c.metadata.id).fsPath, 'c.rivet-project');
    assert.equal(fixture.store.get(projectUnsavedChangesState)[fixture.a.metadata.id], true);
  } finally {
    gate.resolve();
    await fixture.cleanup();
  }
});

test('reselecting the current tab cancels a delayed fresh path open', async () => {
  const started = deferred();
  const gate = deferred();
  const c = createBlankProjectWithDefaultGraph();
  const fixture = await mount(async () => {
    started.resolve();
    await gate.promise;
    return { project: c, evaluation };
  });
  try {
    await act(async () => {
      const opening = fixture.open.openProjectPath('c.rivet-project');
      await started.promise;
      const selection = fixture.activate(fixture.info(fixture.a.metadata.id));
      gate.resolve();
      assert.deepEqual(await Promise.all([opening, selection]), [false, true]);
    });
    assert.equal(fixture.store.get(projectState).metadata.id, fixture.a.metadata.id);
    assert.equal(fixture.info(c.metadata.id), undefined);
    assert.equal(fixture.store.get(graphState).metadata?.description, 'Unsaved live edit');
  } finally {
    gate.resolve();
    await fixture.cleanup();
  }
});

test('new tab registration cannot overwrite edits or path moves made during cache hydration', async () => {
  const started = deferred();
  const gate = deferred();
  const c = createBlankProjectWithDefaultGraph();
  const fixture = await mount(async (path) => ({
    project: path === 'a.rivet-project' ? fixture.a : fixture.b,
    evaluation,
  }));
  const clear = fixture.staticData.clear.bind(fixture.staticData);
  fixture.staticData.clear = async () => {
    started.resolve();
    await gate.promise;
    await clear();
  };
  try {
    await act(async () => {
      const opening = fixture.open.openProjectSnapshot({ project: c, path: 'c.rivet-project' });
      await started.promise;
      assert.equal(fixture.info(c.metadata.id).fsPath, 'c.rivet-project');
      const graph = fixture.store.get(graphState);
      fixture.store.set(graphState, { ...graph, metadata: { ...graph.metadata!, description: 'New live edit' } });
      fixture.metadata.moveProjectPaths([{ from: 'c.rivet-project', to: 'moved-c.rivet-project' }]);
      gate.resolve();
      assert.equal(await opening, true);
    });
    assert.equal(fixture.info(c.metadata.id).fsPath, 'moved-c.rivet-project');
    assert.equal(fixture.store.get(loadedProjectState).path, 'moved-c.rivet-project');
    assert.equal(fixture.store.get(projectUnsavedChangesState)[c.metadata.id], true);
    await act(async () => assert.equal(await fixture.activate(fixture.info(fixture.a.metadata.id)), true));
    assert.equal(
      fixture.store.get(openedProjectSnapshotsState)[c.metadata.id]?.project.graphs[c.metadata.mainGraphId!]!.metadata
        ?.description,
      'New live edit',
    );
  } finally {
    gate.resolve();
    await fixture.cleanup();
  }
});

test('cancelled or unselected opening placeholders cannot steal the active project', async () => {
  const fixture = await mount(async () => ({ project: fixture.b, evaluation }));
  const c = createBlankProjectWithDefaultGraph();
  try {
    await act(async () => {
      const placeholder = await fixture.opening.startOpeningProjectTab({ title: 'C' });
      assert.ok(placeholder);
      await fixture.open.activateProject(fixture.a.metadata.id);
      assert.equal(await fixture.opening.finishOpeningProjectTab(placeholder.openingTabId, { project: c }), false);
      const second = await fixture.opening.startOpeningProjectTab({ title: 'C' });
      assert.ok(second);
      const finishing = fixture.opening.finishOpeningProjectTab(second.openingTabId, { project: c });
      await fixture.opening.cancelOpeningProjectTab(second.openingTabId);
      assert.equal(await finishing, false);
    });
    assert.equal(fixture.store.get(projectState).metadata.id, fixture.a.metadata.id);
    assert.equal(fixture.info(c.metadata.id), undefined);
  } finally {
    await fixture.cleanup();
  }
});

test('verified source and receiver moves retain live session admission; an ordinary rebind still fences it', async () => {
  const fixture = await mount(async () => ({ project: fixture.b, evaluation }));
  const { store, a, b } = fixture;
  const originalSocket = globalThis.WebSocket;
  globalThis.WebSocket = FakeWebSocket as unknown as typeof WebSocket;
  const bindings = store.get(projectBindingRegistryState);
  const sessions = createExecutorSessionRegistry({
    onStateChange() {},
    getProjectBindingLifetime: (id) => bindings.get(id)?.token.toString(),
  });
  try {
    await act(async () =>
      store.set(projectsState, (previous) => ({
        ...previous,
        openedProjects: Object.fromEntries(
          Object.entries(previous.openedProjects).map(([id, info]) => [
            id,
            { ...info, hostedBundleKey: 'server:bundle' },
          ]),
        ),
      })),
    );
    const sourceToken = bindings.get(a.metadata.id)!.token;
    const receiverToken = bindings.get(b.metadata.id)!.token;
    const local = captureDisplayAdmission(a.metadata.id, bindings.capture(), () => false);
    await sessions.connectBundleDebugger(
      a.metadata.id,
      [a.metadata.id, b.metadata.id],
      'ws://synthetic',
      'server:bundle',
    );
    const socket = FakeWebSocket.instances.at(-1)!;
    socket.open();
    const allowed: boolean[] = [];
    sessions.subscribeMessagesForAllProjects((_id, _runtime, _message, _data, _request, admission) =>
      allowed.push(admission?.sourceDisplayAllowed !== false),
    );
    const graph = a.graphs[a.metadata.mainGraphId!]!;
    const execution = {
      projectId: a.metadata.id,
      rootRunId: 'moving-root' as RootRunId,
      graphRunId: 'moving-graph' as GraphRunId,
      graphId: graph.metadata!.id!,
    };
    socket.emitMessage({ message: 'start', data: { execution, project: a, startGraph: graph } });
    assert.deepEqual(allowed, [true]);
    const childGraph = b.graphs[b.metadata.mainGraphId!]!;
    const childNode = TextNodeImpl.create();
    childGraph.nodes.push(childNode);
    const childExecution: GraphExecutionMetadata = {
      projectId: b.metadata.id,
      graphId: childGraph.metadata!.id!,
      rootRunId: 'moving-local' as RootRunId,
      graphRunId: 'moving-local-child' as GraphRunId,
      parentGraphRunId: 'moving-local:entry' as GraphRunId,
    };
    await act(async () => {
      fixture.startBundleRun('moving-local');
      fixture.routeBundle(a.metadata.id, 'graphStart', { graph: childGraph, inputs: {}, execution: childExecution });
    });
    await act(async () => {
      fixture.metadata.moveProjectPaths([
        { from: 'a.rivet-project', to: 'folder/renamed-a.rivet-project' },
        { from: 'b.rivet-project', to: 'folder/b.rivet-project' },
      ]);
      fixture.metadata.moveProjectPaths([
        { from: 'folder/renamed-a.rivet-project', to: 'folder/a-final.rivet-project' },
      ]);
      await fixture.metadata.updateProjectMetadata(
        b.metadata.id,
        {},
        { path: 'folder/b-final.rivet-project', persistedExternally: true, changeSource: 'external-wrapper-rename' },
      );
    });
    assert.equal(bindings.get(a.metadata.id)!.token, sourceToken);
    assert.equal(bindings.get(b.metadata.id)!.token, receiverToken);
    assert.equal(store.get(loadedProjectState).path, 'folder/a-final.rivet-project');
    assert.equal(
      checkDisplayAdmission(
        local,
        b.metadata.id,
        (id) => bindings.get(id),
        () => false,
      ),
      undefined,
    );
    socket.emitMessage({ message: 'graphOutputsReady', data: { execution, graph, outputs: {} } });
    assert.deepEqual(allowed, [true, true]);
    const childFinish = (value: string) =>
      fixture.routeBundle(a.metadata.id, 'nodeFinish', {
        node: childNode,
        processId: 'moving-local-process' as ProcessId,
        execution: childExecution,
        outputs: { ['output' as PortId]: { type: 'string', value } },
      });
    await act(async () => childFinish('after verified move'));
    const childValue = () =>
      store.get(projectExecutionSnapshotsState)[b.metadata.id]!.lastRunDataByNode[childNode.id]![0]!.data.outputData?.[
        'output' as PortId
      ];
    assert.deepEqual(childValue(), { type: 'string', storage: 'inline', value: 'after verified move' });
    await act(async () => {
      await fixture.metadata.updateProjectMetadata(
        a.metadata.id,
        {},
        { path: 'different-document.rivet-project', persistedExternally: true },
      );
    });
    assert.notEqual(bindings.get(a.metadata.id)!.token, sourceToken);
    assert.equal(
      checkDisplayAdmission(
        local,
        b.metadata.id,
        (id) => bindings.get(id),
        () => false,
      ),
      'source-rebound',
    );
    socket.emitMessage({ message: 'done', data: { execution, results: {} } });
    assert.deepEqual(allowed, [true, true, false]);
    await act(async () => childFinish('stale rebind output'));
    assert.deepEqual(childValue(), { type: 'string', storage: 'inline', value: 'after verified move' });
    assert.deepEqual(socket.sent, [], 'path metadata cannot rerun or abort accepted work');
  } finally {
    sessions.disconnectAll();
    globalThis.WebSocket = originalSocket;
    await fixture.cleanup();
  }
});

test('externally persisted rename updates only the saved metadata, preserving live edits and undo', async () => {
  const fixture = await mount(async () => ({ project: fixture.b, evaluation }));
  try {
    await act(async () => {
      assert.equal(
        await fixture.metadata.updateProjectMetadata(
          fixture.a.metadata.id,
          { title: 'Renamed' },
          { persistedExternally: true },
        ),
        true,
      );
    });
    assert.equal(fixture.store.get(projectUnsavedChangesState)[fixture.a.metadata.id], true);
    await act(async () => fixture.store.set(graphState, fixture.a.graphs[fixture.a.metadata.mainGraphId!]!));
    assert.equal(fixture.store.get(projectUnsavedChangesState)[fixture.a.metadata.id], false);
    assert.equal(fixture.store.get(projectState).metadata.title, 'Renamed');
    // Consecutive moves before React rerenders must read current store paths.
    await act(async () => {
      fixture.metadata.moveProjectPaths([{ from: 'a.rivet-project', to: 'first.rivet-project' }]);
      fixture.metadata.moveProjectPaths([{ from: 'first.rivet-project', to: 'second.rivet-project' }]);
    });
    assert.equal(fixture.store.get(loadedProjectState).path, 'second.rivet-project');
  } finally {
    await fixture.cleanup();
  }
});

test('an old workspace with an explicit dirty flag is not silently assigned a clean baseline', async () => {
  const fixture = await mount(async () => ({ project: fixture.b, evaluation }));
  try {
    await act(async () => {
      fixture.store.set(savedProjectContentDigestsState, {});
      fixture.store.set(projectUnsavedChangesState, { [fixture.a.metadata.id]: true });
    });
    assert.equal(fixture.store.get(projectUnsavedChangesState)[fixture.a.metadata.id], true);
    assert.equal(fixture.store.get(savedProjectContentDigestsState)[fixture.a.metadata.id], undefined);
  } finally {
    await fixture.cleanup();
  }
});

test('certifying an earlier snapshot cannot clear newer live edits', async () => {
  const fixture = await mount(async () => ({ project: fixture.b, evaluation }));
  try {
    await act(async () => assert.equal(await fixture.baseline.markCurrentProjectClean({ project: fixture.a }), true));
    assert.equal(fixture.store.get(projectUnsavedChangesState)[fixture.a.metadata.id], true);
  } finally {
    await fixture.cleanup();
  }
});

test('full output survives tab activation and same-document rename, but not committed replacement or tab closure', async () => {
  const fixture = await mount(async () => {
    throw new Error('Unexpected disk load');
  });
  const { store } = fixture;
  const a = structuredClone(fixture.a);
  const b = structuredClone(fixture.b);
  const node = TextNodeImpl.create();
  a.graphs[a.metadata.mainGraphId!]!.nodes.push(node);
  b.graphs[b.metadata.mainGraphId!]!.nodes.push(node);
  try {
    await act(async () => {
      store.set(projectState, a);
      store.set(openedProjectSnapshotsState, { [b.metadata.id]: { project: b } });
      store.set(
        savedProjectContentDigestsState,
        markProjectClean(markProjectClean({}, { project: a }), { project: b }),
      );
      store.set(graphState, { ...store.get(graphState), nodes: [node] });
      store.set(fullscreenOutputNodeState, node.id);
    });
    const aModal = store.get(fullscreenOutputSelectionState);
    assert.ok(aModal);
    await act(async () => assert.equal(await fixture.activate(fixture.info(b.metadata.id)), true));
    assert.equal(store.get(fullscreenOutputNodeState), null);
    await act(async () => store.set(fullscreenOutputNodeState, node.id));
    const bModal = store.get(fullscreenOutputSelectionState);
    assert.ok(bModal);
    await act(async () => assert.equal(await fixture.activate(fixture.info(a.metadata.id)), true));
    assert.equal(store.get(fullscreenOutputSelectionState), aModal);
    await act(async () => fixture.metadata.updateProjectMetadata(a.metadata.id, { title: 'Renamed A' }));
    assert.equal(store.get(fullscreenOutputSelectionState), aModal);
    await act(async () => assert.equal(await fixture.replaceSnapshot(b.metadata.id, { project: b }), true));
    assert.equal(store.get(fullscreenOutputSelectionState), aModal, 'inactive reload leaves the active modal intact');
    await act(async () => assert.equal(await fixture.activate(fixture.info(b.metadata.id)), true));
    assert.equal(store.get(fullscreenOutputSelectionState), null, 'inactive same-ID replacement retires its modal');
    await act(async () => store.set(fullscreenOutputNodeState, node.id));
    await act(async () => assert.equal(await fixture.closeProject(a.metadata.id), true));
    assert.equal(store.get(fullscreenOutputNodeState), node.id, 'closing an inactive tab preserves the active modal');
    await act(async () => assert.equal(await fixture.open.openProjectSnapshot({ project: a }), true));
    assert.equal(store.get(fullscreenOutputNodeState), null, 'a reopened tab cannot inherit its previous modal');
    await act(async () => store.set(fullscreenOutputNodeState, node.id));
    assert.equal(store.get(fullscreenOutputNodeState), node.id);
    await act(async () => assert.equal(await fixture.replaceSnapshot(a.metadata.id, { project: a }), true));
    assert.equal(store.get(fullscreenOutputNodeState), null, 'active same-ID replacement retires its modal too');
  } finally {
    await fixture.cleanup();
  }
});

test('a real graph switch closes its tab modal without resurrecting it through graph history', async () => {
  const fixture = await mount(async () => {
    throw new Error('Unexpected disk load');
  });
  const { store, a } = fixture;
  const original = store.get(graphState);
  const node = TextNodeImpl.create();
  try {
    await act(async () => {
      store.set(graphState, { ...original, nodes: [node] });
      store.set(fullscreenOutputNodeState, node.id);
      assert.equal(store.get(fullscreenOutputNodeState), node.id);
      fixture.switchGraph({ metadata: { id: 'another-graph' as GraphId, name: 'Other' }, nodes: [], connections: [] });
    });
    assert.equal(store.get(fullscreenOutputNodeState), null);
    await act(async () => fixture.switchGraph(a.graphs[a.metadata.mainGraphId!]!));
    assert.equal(store.get(fullscreenOutputNodeState), null);
  } finally {
    await fixture.cleanup();
  }
});

test('failed close replacements retain the only usable active tab', async () => {
  const fixture = await mount(async () => {
    throw new Error('All replacement IO failed');
  });
  try {
    await act(async () => {
      const node = TextNodeImpl.create();
      fixture.store.set(graphState, { ...fixture.store.get(graphState), nodes: [node] });
      fixture.store.set(fullscreenOutputNodeState, node.id);
    });
    const modal = fixture.store.get(fullscreenOutputSelectionState);
    await act(async () => assert.equal(await fixture.closeProject(fixture.a.metadata.id), false));
    assert.equal(fixture.store.get(fullscreenOutputSelectionState), modal);
    assert.equal(fixture.store.get(projectState).metadata.id, fixture.a.metadata.id);
    assert.ok(fixture.info(fixture.a.metadata.id));
    assert.equal(fixture.store.get(projectUnsavedChangesState)[fixture.a.metadata.id], true);
  } finally {
    await fixture.cleanup();
  }
});

test('a recovered file-backed workspace without a saved baseline stays conservatively dirty', async () => {
  const fixture = await mount(async () => ({ project: fixture.b, evaluation }));
  try {
    await act(async () => {
      fixture.store.set(savedProjectContentDigestsState, {});
      fixture.store.set(projectUnsavedChangesState, {});
    });
    assert.equal(fixture.store.get(projectUnsavedChangesState)[fixture.a.metadata.id], true);
    assert.equal(fixture.store.get(savedProjectContentDigestsState)[fixture.a.metadata.id], undefined);
  } finally {
    await fixture.cleanup();
  }
});

test('an external rename cannot certify a recovered workspace without a saved baseline', async () => {
  const fixture = await mount(async () => ({ project: fixture.b, evaluation }));
  try {
    await act(async () => {
      fixture.store.set(savedProjectContentDigestsState, {});
      fixture.store.set(projectUnsavedChangesState, {});
      await fixture.metadata.updateProjectMetadata(
        fixture.a.metadata.id,
        { title: 'Recovered renamed project' },
        { persistedExternally: true },
      );
    });
    assert.equal(fixture.store.get(savedProjectContentDigestsState)[fixture.a.metadata.id], undefined);
    assert.equal(fixture.store.get(projectUnsavedChangesState)[fixture.a.metadata.id], true);
  } finally {
    await fixture.cleanup();
  }
});

test('recovering an inactive workspace establishes the disk baseline without replacing its edits', async () => {
  const fixture = await mount(async () => ({ project: fixture.b, evaluation }));
  try {
    const graphId = fixture.b.metadata.mainGraphId!;
    const graph = fixture.b.graphs[graphId]!;
    await act(async () => {
      fixture.store.set(openedProjectSnapshotsState, {
        [fixture.b.metadata.id]: {
          project: {
            ...fixture.b,
            graphs: {
              ...fixture.b.graphs,
              [graphId]: { ...graph, metadata: { ...graph.metadata!, description: 'Recovered unsaved edit' } },
            },
          },
        },
      });
      assert.equal(await fixture.activate(fixture.info(fixture.b.metadata.id)), true);
    });
    assert.equal(fixture.store.get(graphState).metadata?.description, 'Recovered unsaved edit');
    assert.equal(fixture.store.get(projectUnsavedChangesState)[fixture.b.metadata.id], true);
    await act(async () => fixture.store.set(graphState, graph));
    assert.equal(fixture.store.get(projectUnsavedChangesState)[fixture.b.metadata.id], false);
  } finally {
    await fixture.cleanup();
  }
});

test('recovering an older scratch tab never certifies its edits as saved', async () => {
  const fixture = await mount(async () => ({ project: fixture.b, evaluation }));
  try {
    await act(async () => {
      fixture.store.set(projectsState, (projects) => ({
        ...projects,
        openedProjects: {
          ...projects.openedProjects,
          [fixture.a.metadata.id]: { ...projects.openedProjects[fixture.a.metadata.id]!, fsPath: null },
        },
      }));
      fixture.store.set(savedProjectContentDigestsState, {});
      fixture.store.set(projectUnsavedChangesState, {});
      await fixture.metadata.updateProjectMetadata(
        fixture.a.metadata.id,
        { title: 'Recovered scratch' },
        { persistedExternally: true },
      );
    });
    assert.equal(fixture.store.get(projectUnsavedChangesState)[fixture.a.metadata.id], true);
    assert.equal(fixture.store.get(savedProjectContentDigestsState)[fixture.a.metadata.id], undefined);
  } finally {
    await fixture.cleanup();
  }
});

test('static-data edits during hydration survive in both the live payload and shared cache', async () => {
  const started = deferred();
  const gate = deferred();
  const fixture = await mount(async () => ({ project: fixture.b, evaluation }));
  const c = createBlankProjectWithDefaultGraph();
  const oldId = 'saved-data' as DataId;
  const newId = 'edited-data' as DataId;
  const clear = fixture.staticData.clear.bind(fixture.staticData);
  fixture.staticData.clear = async () => {
    started.resolve();
    await gate.promise;
    await clear();
  };
  let opening!: Promise<boolean>;
  try {
    await act(async () => {
      opening = fixture.open.openProjectSnapshot({ project: c, data: { [oldId]: 'saved payload' } });
      await started.promise;
    });
    await act(async () => {
      const editing = fixture.setStaticData({ [newId]: 'new payload' });
      gate.resolve();
      await editing;
      assert.equal(await opening, true);
    });
    assert.deepEqual(fixture.store.get(projectDataState), { [oldId]: 'saved payload', [newId]: 'new payload' });
    assert.deepEqual(await fixture.staticData.getAll(), [
      { id: oldId, data: 'saved payload' },
      { id: newId, data: 'new payload' },
    ]);
    assert.equal(fixture.store.get(projectDataUnsavedChangesState)[c.metadata.id], true);
  } finally {
    gate.resolve();
    await opening;
    await fixture.cleanup();
  }
});

test('a stale static-data callback cannot write into the project selected afterward', async () => {
  const fixture = await mount(async () => ({ project: fixture.b, evaluation }));
  try {
    const oldCallback = fixture.setStaticData;
    await act(async () => assert.equal(await fixture.activate(fixture.info(fixture.b.metadata.id)), true));
    await act(async () => oldCallback({ ['old-callback' as DataId]: 'wrong project' }));
    assert.deepEqual(fixture.store.get(projectDataState), {});
    assert.deepEqual(await fixture.staticData.getAll(), []);
    assert.notEqual(fixture.store.get(projectDataUnsavedChangesState)[fixture.b.metadata.id], true);
  } finally {
    await fixture.cleanup();
  }
});

test('a failed cache clear preserves live data without mixing caches or blocking the next activation', async () => {
  const fixture = await mount(async (path) => ({
    project: path === 'a.rivet-project' ? fixture.a : fixture.b,
    evaluation,
  }));
  const c = createBlankProjectWithDefaultGraph();
  const oldId = 'previous-project-data' as DataId;
  const newId = 'loaded-project-data' as DataId;
  const clear = fixture.staticData.clear.bind(fixture.staticData);
  try {
    await fixture.staticData.insert(oldId, 'previous payload');
    fixture.staticData.clear = async () => {
      throw new Error('Cache clear unavailable');
    };
    await act(async () => {
      assert.equal(await fixture.open.openProjectSnapshot({ project: c, data: { [newId]: 'loaded payload' } }), true);
    });
    assert.deepEqual(fixture.store.get(projectDataState), { [newId]: 'loaded payload' });
    assert.deepEqual(await fixture.staticData.getAll(), [{ id: oldId, data: 'previous payload' }]);

    fixture.staticData.clear = clear;
    await act(async () => assert.equal(await fixture.activate(fixture.info(fixture.a.metadata.id)), true));
    assert.deepEqual(fixture.store.get(projectDataState), {});
    assert.deepEqual(await fixture.staticData.getAll(), []);
  } finally {
    fixture.staticData.clear = clear;
    await fixture.cleanup();
  }
});

test('closing can finish when its failed replacement was itself closed during IO', async () => {
  const started = deferred();
  const gate = deferred();
  const fixture = await mount(async () => {
    started.resolve();
    await gate.promise;
    return { project: fixture.b, evaluation };
  });
  try {
    await act(async () => {
      const closing = fixture.closeProject(fixture.a.metadata.id);
      await started.promise;
      assert.equal(await fixture.closeProject(fixture.b.metadata.id), true);
      gate.resolve();
      assert.equal(await closing, true);
    });
    assert.deepEqual(fixture.store.get(projectsState).openedProjectsSortedIds, []);
  } finally {
    gate.resolve();
    await fixture.cleanup();
  }
});

test('legacy cache recovery preserves existing entries and edits arriving during its read', async () => {
  const fixture = await mount(async () => ({ project: fixture.b, evaluation }));
  const started = deferred();
  const gate = deferred();
  const oldId = '__proto__' as DataId;
  const newId = 'new-payload' as DataId;
  const getAll = fixture.staticData.getAll.bind(fixture.staticData);
  fixture.staticData.getAll = async () => {
    const data = await getAll();
    started.resolve();
    await gate.promise;
    return data;
  };
  try {
    await fixture.staticData.insert(oldId, 'retained');
    await fixture.restoreStaticData();
    await started.promise;
    await act(async () => {
      const editing = fixture.setStaticData({ [newId]: 'edited' });
      gate.resolve();
      await editing;
    });
    assert.deepEqual(fixture.store.get(projectDataState), { [oldId]: 'retained', [newId]: 'edited' });
    await flushHybridStorageGroup('project');
    const persisted = JSON.parse((await fixture.storage.getItem(getWorkspaceRecoveryStorage().key))!).groups.project;
    assert.deepEqual(persisted.projectDataState, { [oldId]: 'retained', [newId]: 'edited' });
  } finally {
    gate.resolve();
    await fixture.cleanup();
  }
});

test('a legacy cache payload is unsaved until a real project save, not certified by recovery', async () => {
  const fixture = await mount(async () => ({ project: fixture.b, evaluation }));
  try {
    await fixture.staticData.insert('recovered' as DataId, 'not yet in the project file');
    await fixture.restoreStaticData();
    assert.deepEqual(fixture.store.get(projectDataState), { recovered: 'not yet in the project file' });
    assert.equal(fixture.store.get(projectDataUnsavedChangesState)[fixture.a.metadata.id], true);
  } finally {
    await fixture.cleanup();
  }
});

test('legacy cache recovery cannot mix data into a newer load of the same project', async () => {
  const fixture = await mount(async () => ({ project: fixture.b, evaluation }));
  const started = deferred();
  const gate = deferred();
  fixture.staticData.getAll = async () => {
    started.resolve();
    await gate.promise;
    return [{ id: 'stale' as DataId, data: 'old cache' }];
  };
  try {
    await fixture.restoreStaticData();
    await started.promise;
    await act(async () => {
      await runLatestProjectActivation(fixture.store, async () => {
        fixture.store.set(projectDataState, {});
        return true;
      });
      gate.resolve();
    });
    assert.deepEqual(fixture.store.get(projectDataState), {});
  } finally {
    gate.resolve();
    await fixture.cleanup();
  }
});

test('a persisted active payload never restores another project from the global cache', async () => {
  const fixture = await mount(async () => ({ project: fixture.b, evaluation }));
  let reads = 0;
  fixture.staticData.getAll = async () => {
    reads += 1;
    return [{ id: 'wrong-project' as DataId, data: 'residual' }];
  };
  try {
    await act(async () => fixture.store.set(projectDataState, { ['active' as DataId]: 'correct payload' }));
    await fixture.restoreStaticData();
    assert.equal(reads, 0);
    assert.deepEqual(fixture.store.get(projectDataState), { active: 'correct payload' });
  } finally {
    await fixture.cleanup();
  }
});

test('delayed close cleanup cannot dispose code models used by an immediately reopened tab', async () => {
  const fixture = await mount(async () => ({ project: fixture.b, evaluation }));
  const timeouts: (() => void)[] = [];
  const originalTimeout = window.setTimeout;
  window.setTimeout = ((callback: () => void) => {
    timeouts.push(callback);
    return 1;
  }) as typeof window.setTimeout;
  const model = {
    disposed: false,
    getValue: () => 'code',
    dispose() {
      this.disposed = true;
    },
  };
  try {
    await act(async () => assert.equal(await fixture.closeProject(fixture.b.metadata.id), true));
    await act(async () => assert.equal(await fixture.open.openProjectSnapshot({ project: fixture.b }), true));
    getOrCreateCodeEditorModel({
      cacheKey: `project:${fixture.b.metadata.id}|graph:main|node:code`,
      text: 'code',
      createModel: () => model as never,
    });
    timeouts.forEach((callback) => callback());
    await import('../utils/monaco/codeEditorModelCache.js');
    assert.equal(model.disposed, false);
  } finally {
    window.setTimeout = originalTimeout;
    clearCodeEditorModelCache();
    await fixture.cleanup();
  }
});
