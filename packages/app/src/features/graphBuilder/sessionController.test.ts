import { createTestPolicyWorkspace, policyResult } from './policyRunnerTestFixture.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { type GraphId, type NodeGraph, type NodeId, type Project, type ProjectId } from '@valerypopoff/rivet2-core';
import {
  GRAPH_BUILDER_LIMITS,
  GRAPH_BUILDER_PROTOCOL_VERSION,
  type GraphBuilderDecision,
  type GraphBuilderDocumentPatchResult,
  type GraphBuilderProjectDraftDelta,
  type GraphBuilderReadResult,
  type GraphDraftDelta,
  type GraphValidationResult,
} from '../../domain/graphBuilder/index.js';
import type { GraphBuilderBaseIdentity } from './identity.js';
import {
  GRAPH_BUILDER_METRICS_VERSION,
  GraphBuilderSessionController,
  type GraphBuilderPolicyExecutionResult,
  type GraphBuilderPolicyTurn,
  type GraphBuilderSessionControllerOptions,
  type GraphBuilderMetricsEvent,
} from './sessionController.js';

const projectId = 'project' as ProjectId;
const graphId = 'graph' as GraphId;

function emptyProject(): Omit<Project, 'data'> {
  return {
    metadata: { id: projectId, title: 'Project', description: '' },
    graphs: {
      [graphId]: {
        metadata: { id: graphId, name: 'Graph', description: '' },
        nodes: [],
        connections: [],
      },
    },
    plugins: [],
  };
}

function baseIdentity(): GraphBuilderBaseIdentity {
  return {
    projectId,
    activeGraphId: graphId,
    editorRevision: 0,
    projectFingerprint: 'project-fingerprint',
    projectCanonicalIdentity: '{}',
    registryContractFingerprint: 'registry-fingerprint',
    registryContractCanonicalIdentity: '{}',
    referencedProjectsFingerprint: 'references-fingerprint',
    referencedProjectsCanonicalIdentity: '{}',
    policyConfigFingerprint: 'policy-fingerprint',
    validationRulesVersion: '1',
    protocolVersion: GRAPH_BUILDER_PROTOCOL_VERSION,
  };
}

function delta(): GraphDraftDelta {
  return {
    graphId,
    addedNodes: [{ nodeId: 'created' as NodeId, type: 'text', title: 'Text' }],
    removedNodes: [],
    updatedNodes: [],
    addedConnections: [],
    removedConnections: [],
  };
}

function projectDelta(graphDelta: GraphDraftDelta = delta()): GraphBuilderProjectDraftDelta {
  return { graphDeltas: [graphDelta] };
}

class FakeKernel {
  private draft = emptyProject();
  access() {
    return 'editable' as const;
  }
  compose(): never {
    assert.fail('Unexpected composition');
  }
  editHelpers(): never {
    assert.fail('Unexpected helper edit');
  }
  private revision = 0;

  checkpoint() {
    const draft = structuredClone(this.draft);
    const revision = this.revision;
    return {
      accept: () => {},
      restore: () => {
        this.draft = draft;
        this.revision = revision;
      },
    };
  }

  readonly appliedPatchIds: string[] = [];
  readonly replacedDocuments: Array<{ path: string; contents: string }> = [];

  constructor(private readonly secondPatch?: 'revert' | 'no-op') {}

  applyDocumentPatch(patch: {
    patchId: string;
    expectedDraftRevision: number;
    unifiedDiff: string;
  }): GraphBuilderDocumentPatchResult {
    return this.#applyAcceptedEdit(patch);
  }

  replaceDocument(patch: {
    patchId: string;
    expectedDraftRevision: number;
    path: string;
    contents: string;
  }): GraphBuilderDocumentPatchResult {
    this.replacedDocuments.push({ path: patch.path, contents: patch.contents });
    return this.#applyAcceptedEdit(patch);
  }

  #applyAcceptedEdit(patch: { patchId: string; expectedDraftRevision: number }): GraphBuilderDocumentPatchResult {
    if (patch.expectedDraftRevision !== this.revision) {
      return {
        disposition: 'rejected',
        patchId: patch.patchId,
        baseRevision: this.revision,
        draftRevision: this.revision,
        diagnostics: [
          {
            diagnosticKey: 'expected-draft-revision',
            ruleId: 'expected-draft-revision',
            rulesVersion: '1',
            severity: 'error',
            verification: 'verified',
            message: 'The document edit was proposed against a stale virtual graph draft revision.',
            expected: patch.expectedDraftRevision,
            actual: this.revision,
            repairHint: 'Regenerate the edit against the current draft revision.',
          },
        ],
      };
    }
    this.appliedPatchIds.push(patch.patchId);
    const effect = this.revision === 1 ? this.secondPatch : undefined;
    if (effect === 'no-op') {
      return {
        disposition: 'no-op',
        patchId: patch.patchId,
        baseRevision: this.revision,
        draftRevision: this.revision,
        delta: { graphDeltas: [] },
        diagnostics: [],
      };
    }
    const nodes = this.draft.graphs[graphId]!.nodes;
    const change = delta();
    if (effect === 'revert') {
      nodes.pop();
      change.removedNodes = change.addedNodes;
      change.addedNodes = [];
    } else {
      nodes.push({
        id: 'created' as NodeId,
        type: 'text',
        title: 'Text',
        visualData: { x: 0, y: 0 },
        data: { text: 'Hello' },
      });
    }
    const baseRevision = this.revision++;
    return {
      disposition: 'applied',
      patchId: patch.patchId,
      baseRevision,
      draftRevision: this.revision,
      delta: projectDelta(change),
      diagnostics: [],
    };
  }

  getDraft() {
    return structuredClone(this.draft);
  }

  getEditNotice() {
    return '';
  }

  getLastEditGraphs() {
    return [{ graphId, graphName: 'Main', graphChange: 'modified' as const }];
  }

  getProjectDraftDelta() {
    return this.hasDraftChanges() ? projectDelta() : { graphDeltas: [] };
  }

  getDraftRevision() {
    return this.revision;
  }

  hasDraftChanges() {
    return this.draft.graphs[graphId]!.nodes.length > 0;
  }
}

type ControllerOptions = Pick<GraphBuilderSessionControllerOptions, 'executePolicy'> &
  Partial<Omit<GraphBuilderSessionControllerOptions, 'base' | 'policyVersion' | 'executePolicy'>>;

type SuccessfulRead = Extract<GraphBuilderReadResult, { status: 'ok' }>;

function readResult(
  { requestId, requestIndex, observedDraftRevision }: Parameters<GraphBuilderSessionControllerOptions['read']>[1],
  payload: SuccessfulRead['payload'] = null,
): SuccessfulRead {
  return { requestId, requestIndex, observedDraftRevision, status: 'ok', payload };
}

function createController(options: ControllerOptions) {
  const kernel = options.kernel ?? new FakeKernel();
  let commitCount = 0;
  const controller = new GraphBuilderSessionController({
    base: baseIdentity(),
    buildWorkspaceContext: createTestPolicyWorkspace,
    commit: ({ draftRevision, summary }) => {
      commitCount += 1;
      return {
        status: 'committed',
        commitId: 'commit',
        draftRevision,
        summary,
      };
    },
    policyVersion: 'policy-v1',
    read: async (_request, context) => readResult(context),
    request: 'Create a text node',
    validateDraft: () => ({ completeness: 'complete', diagnostics: [], blockingDiagnosticKeys: [] }),
    verifyIdentity: () => ({ matches: true, currentFingerprint: 'project-fingerprint' }),
    ...options,
    kernel,
  });
  return { controller, kernel, getCommitCount: () => commitCount };
}

const createPatchDecision = (baseRevision = 0): Extract<GraphBuilderDecision, { type: 'apply-patch' }> => ({
  type: 'apply-patch',
  baseRevision,
  unifiedDiff: ['--- a/graphs/graph.yaml', '+++ b/graphs/graph.yaml', '@@ -1,1 +1,1 @@', '-before', '+after'].join(
    '\n',
  ),
  summary: 'Created a text node.',
});

const createReplacementDecision = (baseRevision = 0): Extract<GraphBuilderDecision, { type: 'replace-document' }> => ({
  type: 'replace-document',
  baseRevision,
  path: 'graphs/graph.yaml',
  content: 'version: 1\ngraph:\n  metadata:\n    id: graph\n',
  summary: 'Replaced the graph document.',
});

function createPatchOrReadyDecision(turn: GraphBuilderPolicyTurn): GraphBuilderDecision {
  return turn.draftRevision === 0
    ? createPatchDecision(turn.draftRevision)
    : {
        type: 'ready',
        summary: 'Created a text node.',
      };
}

function sessionFailure(controller: GraphBuilderSessionController) {
  const state = controller.getState();
  assert.equal(state.status, 'failed');
  assert.equal(state.result.status, 'failed');
  return state.result.failure;
}

test('a successful policy patch remains private until explicit Apply', async () => {
  const turns: GraphBuilderPolicyTurn[] = [];
  const { controller, getCommitCount } = createController({
    executePolicy: async (turn) => {
      turns.push(structuredClone(turn));
      return policyResult(turn, createPatchOrReadyDecision(turn));
    },
  });

  await controller.start();
  assert.equal(turns.length, 2);
  assert.equal(turns[1]!.phase, 'reviewing');
  assert.equal(turns[1]!.draftRevision, 1);
  assert.ok(turns[1]!.transcript.some((item) => item.type === 'compacted' && item.originalType === 'patch-result'));
  const prepared = controller.getState();
  assert.equal(prepared.status, 'ready-for-preview');
  assert.deepEqual(prepared.preview.delta, projectDelta());
  assert.equal(getCommitCount(), 0);

  await controller.apply();
  assert.equal(controller.getState().status, 'committed');
  assert.equal(getCommitCount(), 1);
  await controller.apply();
  assert.equal(getCommitCount(), 1);
});

test('document replacement requires complete current-document coverage visible to the policy turn', async () => {
  const kernel = new FakeKernel();
  const workspace = createTestPolicyWorkspace();
  const { path, content: source, digest, totalLength } = workspace.activeDocument;
  const split = 5;
  let policyCalls = 0;
  const { controller } = createController({
    kernel,
    buildWorkspaceContext: () => ({
      ...workspace,
      activeDocument: {
        ...workspace.activeDocument,
        endOffset: split,
        nextOffset: split,
        content: source.slice(0, split),
        truncated: true,
      },
    }),
    executePolicy: async (turn) => {
      policyCalls += 1;
      if (policyCalls === 1) {
        return policyResult(turn, createReplacementDecision(turn.draftRevision));
      }
      if (policyCalls === 2) {
        assert.ok(
          turn.diagnostics.some((diagnostic) => diagnostic.ruleId === 'replacement-requires-complete-document'),
        );
        return policyResult(turn, {
          type: 'request-context',
          requests: [{ type: 'read-virtual-document', path, startOffset: split }],
        });
      }
      if (policyCalls === 3) return policyResult(turn, createReplacementDecision(turn.draftRevision));
      assert.equal(turn.phase, 'reviewing');
      assert.equal(turn.draftRevision, 1);
      assert.ok(
        turn.transcript.some(
          (item) => item.type === 'compacted' && item.originalType === 'decision' && item.summary.includes('replacing'),
        ),
      );
      return policyResult(turn, { type: 'ready', summary: 'Replaced the complete graph document.' });
    },
    read: async (request, context) => {
      assert.equal(request.type, 'read-virtual-document');
      return readResult(context, {
        contents: source.slice(split),
        digest,
        draftRevision: context.observedDraftRevision,
        endOffset: totalLength,
        graphId,
        lineCount: 1,
        path,
        startOffset: split,
        startLine: 1,
        totalLength,
        totalLineCount: 1,
        truncated: false,
      });
    },
  });

  await controller.start();
  const state = controller.getState();
  assert.equal(state.status, 'ready-for-preview');
  assert.deepEqual(state.preview.delta, projectDelta());
  assert.equal(policyCalls, 4);
  assert.deepEqual(kernel.replacedDocuments, [{ path, contents: createReplacementDecision().content }]);
});

test('compacted reads cannot authorize replacing a sibling after a failed refinement', async () => {
  const kernel = new FakeKernel();
  const workspace = createTestPolicyWorkspace();
  const path = 'graphs/helper.yaml';
  const source = 'a'.repeat(20_000);
  workspace.documents.push({
    graphId: 'helper' as GraphId,
    path,
    name: 'Helper',
    access: 'editable',
    totalLength: source.length,
    totalLines: 1,
    digest: 'helper-digest',
  });
  let calls = 0;
  const { controller } = createController({
    kernel,
    limits: { maxTranscriptBytes: 5_000, maxPolicyAttempts: 6 },
    buildWorkspaceContext: () => workspace,
    executePolicy: async (turn) => {
      calls++;
      if (calls <= 2)
        return policyResult(turn, {
          type: 'request-context',
          requests: [{ type: 'read-virtual-document', path, startOffset: calls === 1 ? 0 : 10_000 }],
        });
      if (calls === 3) {
        assert.ok(turn.transcript.some((item) => item.type === 'compacted' && item.originalType === 'read-result'));
        return policyResult(turn, { ...createPatchDecision(), complete: true });
      }
      if (calls === 4) throw new Error('Offline');
      if (calls === 6) {
        assert.equal(turn.diagnostics[0]?.ruleId, 'replacement-requires-complete-document');
        return policyResult(turn, { type: 'no-change', summary: 'Keep the original preview.' });
      }
      return policyResult(turn, {
        type: 'replace-document',
        path,
        content: 'updated helper',
        baseRevision: turn.draftRevision,
        complete: true,
      });
    },
    read: async (request, context) => {
      assert.equal(request.type, 'read-virtual-document');
      const startOffset = request.startOffset!;
      const endOffset = startOffset + 10_000;
      return readResult(context, {
        contents: source.slice(startOffset, endOffset),
        digest: 'helper-digest',
        draftRevision: context.observedDraftRevision,
        endOffset,
        graphId: 'helper',
        lineCount: 1,
        path,
        startOffset,
        startLine: 1,
        totalLength: source.length,
        totalLineCount: 1,
        truncated: endOffset < source.length,
        ...(endOffset < source.length ? { nextOffset: endOffset } : {}),
      });
    },
  });
  await controller.start();
  assert.equal(controller.getState().status, 'ready-for-preview');
  await controller.refine('Try another change');
  await controller.refine('Update the helper read earlier');
  const reviewed = controller.getState();
  assert.equal(reviewed.status, 'ready-for-preview');
  assert.equal(calls, 6);
  assert.equal(reviewed.preview.draftRevision, 1);
  assert.deepEqual(kernel.replacedDocuments, []);
});

test('a stale document replacement is rejected with diagnostics and repaired on a later turn', async () => {
  const kernel = new FakeKernel();
  const phases: GraphBuilderPolicyTurn['phase'][] = [];
  let policyCalls = 0;
  const { controller } = createController({
    kernel,
    executePolicy: async (turn) => {
      phases.push(turn.phase);
      policyCalls += 1;
      if (policyCalls === 1) {
        return policyResult(turn, createReplacementDecision(turn.draftRevision + 1));
      }
      if (policyCalls === 2) {
        assert.ok(turn.diagnostics.some((diagnostic) => diagnostic.ruleId === 'expected-draft-revision'));
        return policyResult(turn, createReplacementDecision(turn.draftRevision));
      }
      return policyResult(turn, { type: 'ready', summary: 'Replaced the graph document.' });
    },
  });

  await controller.start();

  const state = controller.getState();
  assert.equal(state.status, 'ready-for-preview');
  assert.deepEqual(phases, ['gathering-context', 'repairing', 'reviewing']);
  assert.equal(kernel.getDraftRevision(), 1);
  assert.equal(kernel.replacedDocuments.length, 2);
});

test('session and derived correlation identifiers stay within the portable protocol limit', async () => {
  const executePolicy = async (turn: GraphBuilderPolicyTurn): Promise<GraphBuilderPolicyExecutionResult> =>
    policyResult(turn, createPatchOrReadyDecision(turn));

  for (const sessionId of ['', ' padded ', 's'.repeat(GRAPH_BUILDER_LIMITS.maxIdentifierLength + 1)]) {
    assert.throws(() => createController({ executePolicy, sessionId }), /session IDs must contain/);
  }

  const turns: GraphBuilderPolicyTurn[] = [];
  const readIds: string[] = [];
  const kernel = new FakeKernel();
  let policyCalls = 0;
  const { controller } = createController({
    kernel,
    sessionId: 's'.repeat(GRAPH_BUILDER_LIMITS.maxIdentifierLength),
    executePolicy: async (turn) => {
      turns.push(structuredClone(turn));
      policyCalls += 1;
      if (policyCalls === 1) {
        throw Object.assign(new Error('invalid decision'), { code: 'invalid-decision' });
      }
      return policyResult(
        turn,
        policyCalls === 2
          ? {
              type: 'request-context',
              requests: [{ type: 'get-diagnostics' }],
            }
          : createPatchOrReadyDecision(turn),
      );
    },
    read: async (_request, context) => {
      readIds.push(context.requestId);
      return readResult(context);
    },
  });

  await controller.start();
  assert.equal(controller.getState().status, 'ready-for-preview');
  assert.equal(turns.length, 4);
  for (const turn of turns) {
    assert.ok(turn.sessionId.length <= GRAPH_BUILDER_LIMITS.maxIdentifierLength);
    assert.ok(turn.turnId.length <= GRAPH_BUILDER_LIMITS.maxIdentifierLength);
    assert.ok(turn.attemptId.length <= GRAPH_BUILDER_LIMITS.maxIdentifierLength);
    for (const diagnostic of turn.diagnostics) {
      assert.ok(diagnostic.diagnosticKey.length <= GRAPH_BUILDER_LIMITS.maxIdentifierLength);
    }
  }
  assert.equal(readIds.length, 1);
  assert.ok(readIds[0]!.length <= GRAPH_BUILDER_LIMITS.maxIdentifierLength);
  assert.equal(kernel.appliedPatchIds.length, 1);
  assert.ok(kernel.appliedPatchIds[0]!.length <= GRAPH_BUILDER_LIMITS.maxIdentifierLength);
});

test('a subscriber that rejects its initial snapshot cannot break the session', async () => {
  const { controller } = createController({
    executePolicy: async (turn) => policyResult(turn, createPatchOrReadyDecision(turn)),
  });
  const unsubscribe = controller.subscribe(() => {
    throw new Error('broken observer');
  });

  await controller.start();
  assert.equal(controller.getState().status, 'ready-for-preview');
  unsubscribe();
  await controller.cancel();
});

test('a commit-time eligibility loss is reported accurately and retains the private preview', async () => {
  const { controller } = createController({
    executePolicy: async (turn) => policyResult(turn, createPatchOrReadyDecision(turn)),
    commit: () => ({
      status: 'ineligible',
      commitId: 'commit',
      reason: 'Stop the current graph run before applying this draft.',
    }),
  });

  await controller.start();
  assert.equal(controller.getState().status, 'ready-for-preview');
  await controller.apply();
  const state = controller.getState();
  assert.equal(state.status, 'failed');
  assert.equal(state.result.status, 'failed');
  assert.equal(state.result.failure.code, 'commit-ineligible');
  assert.equal(state.result.failure.userMessage, 'Stop the current graph run before applying this draft.');
  assert.ok(state.retainedPreview);
});

test('terminal decisions use the canonical base-to-draft difference rather than revision history', async () => {
  const kernel = new FakeKernel('revert');
  let policyCalls = 0;
  const { controller, getCommitCount } = createController({
    kernel,
    executePolicy: async (turn) => {
      policyCalls += 1;
      if (policyCalls <= 2) {
        return policyResult(turn, createPatchDecision(turn.draftRevision));
      }
      return policyResult(turn, {
        type: 'no-change',
        summary: 'The requested graph already matches the current draft.',
      });
    },
  });

  await controller.start();
  assert.equal(kernel.getDraftRevision(), 2);
  assert.equal(kernel.hasDraftChanges(), false);
  assert.equal(controller.getState().status, 'no-change');
  assert.equal(getCommitCount(), 0);
  assert.equal(policyCalls, 3);
});

test('preview exposes the cumulative base-to-draft delta after a final no-op patch', async () => {
  const kernel = new FakeKernel('no-op');
  let policyCalls = 0;
  const { controller } = createController({
    kernel,
    executePolicy: async (turn) => {
      policyCalls += 1;
      if (policyCalls > 2) {
        return policyResult(turn, {
          type: 'ready',
          summary: 'The last patch made no changes.',
        });
      }
      return policyResult(turn, createPatchDecision(turn.draftRevision));
    },
  });

  await controller.start();
  const state = controller.getState();
  assert.equal(state.status, 'ready-for-preview');
  assert.equal(policyCalls, 3);
  assert.deepEqual(state.preview.delta, projectDelta());
  assert.equal(state.preview.summary, '1 node added in 1 graph.');
  assert.equal('draft' in state.preview, false);
});

test('context reads run in parallel and are returned to the next policy turn in request order', async () => {
  const secondFinished = Promise.withResolvers<void>();
  const completions: number[] = [];
  let policyCalls = 0;
  const { controller } = createController({
    executePolicy: async (turn) => {
      policyCalls += 1;
      if (policyCalls === 1) {
        return policyResult(turn, {
          type: 'request-context',
          requests: [{ type: 'list-project-resources', kinds: ['graph'], limit: 1 }, { type: 'get-diagnostics' }],
        });
      }
      if (policyCalls === 2) {
        assert.deepEqual(
          turn.contextResults.map((result) => result.requestIndex),
          [0, 1],
        );
        assert.equal(
          turn.transcript.filter((item) => item.type === 'read-result').length,
          0,
          'the immediate read results must not be serialized twice',
        );
      }
      if (policyCalls === 3) {
        assert.equal(
          turn.transcript.filter((item) => item.type === 'compacted' && item.originalType === 'read-result').length,
          2,
          'read results become digest history after an accepted edit advances the revision',
        );
        assert.equal(turn.transcript.filter((item) => item.type === 'read-result').length, 0);
      }
      return policyResult(turn, createPatchOrReadyDecision(turn));
    },
    read: async (_request, context) => {
      // The first request can only complete if both reads have started.
      if (context.requestIndex === 0) await secondFinished.promise;
      completions.push(context.requestIndex);
      if (context.requestIndex === 1) secondFinished.resolve();
      return readResult(context, { index: context.requestIndex });
    },
  });

  await controller.start();
  assert.deepEqual(completions, [1, 0]);
  assert.equal(controller.getState().status, 'ready-for-preview');
});

test('a failed context read leaves an independent pending read usable', async () => {
  const turns: GraphBuilderPolicyTurn[] = [];
  const { controller } = createController({
    executePolicy: async (turn) => {
      turns.push(turn);
      return policyResult(
        turn,
        turns.length === 1
          ? {
              type: 'request-context',
              requests: [{ type: 'get-diagnostics' }, { type: 'list-project-resources', kinds: ['graph'], limit: 1 }],
            }
          : createPatchOrReadyDecision(turn),
      );
    },
    read: async (_request, context) => {
      if (!context.requestIndex) throw new Error('Reader unavailable');
      await setImmediate();
      context.abortSignal.throwIfAborted();
      return readResult(context, { count: 1 });
    },
  });
  await controller.start();
  assert.equal(controller.getState().status, 'ready-for-preview');
  assert.deepEqual(
    turns[1]!.contextResults.map((r) => r.status),
    ['failed', 'ok'],
  );
});

test('aggregate read results are bounded before the next policy turn instead of exhausting the session', async () => {
  const largePayload = Array.from({ length: 10 }, (_, index) => `${index}:${'x'.repeat(16_000)}`);
  let policyCalls = 0;
  const { controller } = createController({
    executePolicy: async (turn) => {
      policyCalls += 1;
      if (policyCalls === 1) {
        return policyResult(turn, {
          type: 'request-context',
          requests: [{ type: 'list-project-resources', kinds: ['graph'], limit: 1 }, { type: 'get-diagnostics' }],
        });
      }

      if (policyCalls === 2) {
        assert.equal(turn.contextResults.length, 2);
        assert.deepEqual(
          turn.contextResults.map((result) => result.requestIndex),
          [0, 1],
        );
        assert.ok(turn.contextResults.some((result) => result.status === 'ok'));
        assert.ok(
          turn.contextResults.some(
            (result) => result.status === 'failed' && result.error.code === 'read-result-budget-exceeded',
          ),
        );
      }
      return policyResult(turn, createPatchOrReadyDecision(turn));
    },
    read: async (_request, context) => readResult(context, { chunks: largePayload }),
  });

  await controller.start();
  assert.equal(controller.getState().status, 'ready-for-preview');
  assert.equal(policyCalls, 3);
});

test('clarification keeps the session resumable and rejects token reuse with different content', async () => {
  let calls = 0;
  const { controller } = createController({
    executePolicy: async (turn) => {
      calls += 1;
      return calls === 1
        ? policyResult(turn, { type: 'clarify', question: 'Which output format?' })
        : policyResult(turn, createPatchOrReadyDecision(turn));
    },
  });

  await controller.start();
  const awaiting = controller.getState();
  assert.equal(awaiting.status, 'awaiting-user');
  await controller.resume(awaiting.resumeToken, 'JSON');
  assert.equal(controller.getState().status, 'ready-for-preview');
  await controller.resume(awaiting.resumeToken, 'JSON');
  assert.equal(controller.getState().status, 'ready-for-preview');
  await controller.resume(awaiting.resumeToken, 'YAML');
  assert.equal(controller.getState().status, 'failed');
});

for (const clarificationTtlMs of [10, 1_000]) {
  test(`clarification expires at the earlier of its ${clarificationTtlMs}ms lifetime and the session deadline`, async (t) => {
    t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1_000 });
    const { controller } = createController({
      executePolicy: async (turn) => policyResult(turn, { type: 'clarify', question: 'Which output format?' }),
      limits: { clarificationTtlMs, maxWallTimeMs: 100 },
    });
    await controller.start();
    const awaiting = controller.getState();
    assert.equal(awaiting.status, 'awaiting-user');
    const ttl = Math.min(clarificationTtlMs, 100);
    assert.equal(awaiting.expiresAt, 1_000 + ttl);
    t.mock.timers.tick(ttl - 1);
    assert.equal(controller.getState().status, 'awaiting-user');
    t.mock.timers.tick(1);
    assert.equal(controller.getState().status, 'expired');
  });
}

test('identity changes after a provider await terminate as conflicted without applying a patch', async () => {
  let current = true;
  const kernel = new FakeKernel();
  const { controller } = createController({
    kernel,
    executePolicy: async (turn) => {
      current = false;
      return policyResult(turn, createPatchOrReadyDecision(turn));
    },
    verifyIdentity: () => ({
      matches: current,
      currentFingerprint: current ? 'project-fingerprint' : 'changed',
    }),
  });

  await controller.start();
  assert.equal(controller.getState().status, 'conflicted');
  assert.equal(kernel.getDraftRevision(), 0);
});

test('provider error accessors cannot escape the controller error boundary', async () => {
  const providerError = new Error('provider failed');
  Object.defineProperties(providerError, {
    code: {
      get() {
        throw new Error('hostile code accessor');
      },
    },
    usage: {
      get() {
        throw new Error('hostile usage accessor');
      },
    },
  });
  const { controller } = createController({
    executePolicy: async () => {
      throw providerError;
    },
  });

  await controller.start();
  assert.equal(sessionFailure(controller).code, 'policy-failed');
});

test('successful provider result accessors fail through typed policy validation', async () => {
  const { controller } = createController({
    executePolicy: async (turn) => {
      const result = policyResult(turn, createPatchDecision());
      Object.defineProperty(result, 'usage', {
        get() {
          throw new Error('hostile usage accessor');
        },
      });
      return result;
    },
  });

  await controller.start();
  assert.equal(sessionFailure(controller).code, 'invalid-policy-usage');
});

for (const stop of ['cancel', 'inactivity', 'hard deadline']) {
  test(`${stop} aborts the provider and ignores its late patch`, async (t) => {
    t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1_000 });
    const pending = Promise.withResolvers<Parameters<ControllerOptions['executePolicy']>>();
    const response = Promise.withResolvers<GraphBuilderPolicyExecutionResult>();
    const metrics: GraphBuilderMetricsEvent[] = [];
    const { controller, kernel } = createController({
      executePolicy: (...args) => {
        pending.resolve(args);
        return response.promise;
      },
      limits: { maxInactivityMs: 15, maxWallTimeMs: 40 },
      metricsSink: { record: (event) => metrics.push(event) },
    });

    const session = controller.start();
    const [turn, signal, heartbeat, onDispatch] = await pending.promise;
    onDispatch({ inputTokens: 500, outputTokens: 1000, costUsd: 0.02 });
    assert.equal(signal.aborted, false);
    if (stop === 'cancel') {
      await controller.cancel();
    } else {
      if (stop === 'hard deadline') {
        for (let i = 0; i < 3; i++) {
          t.mock.timers.tick(10);
          heartbeat();
        }
      }
      t.mock.timers.tick(stop === 'inactivity' ? 14 : 9);
      assert.equal(signal.aborted, false);
      t.mock.timers.tick(1);
    }

    await session;
    assert.equal(signal.aborted, true);
    const outcome = stop === 'cancel' ? 'canceled' : 'expired';
    assert.equal(controller.getState().status, outcome);
    response.resolve(policyResult(turn, createPatchDecision()));
    await setImmediate();
    assert.equal(controller.getState().status, outcome);
    assert.equal(kernel.getDraftRevision(), 0);
    assert.equal(metrics.length, 1);
    assert.equal(metrics[0]?.protocolVersion, GRAPH_BUILDER_METRICS_VERSION);
    assert.equal(metrics[0]?.outcome, outcome);
    assert.equal(metrics[0]?.inputTokens, undefined);
    assert.equal(metrics[0]?.usageCompleteness, 'unavailable');
    const attempt = controller.getTrace().attempts[0]!;
    assert.equal(attempt.error, 'aborted');
    assert.equal(attempt.usage.reservation?.costUsd, 0.02);
    assert.equal(attempt.usage.costUsd, undefined);
  });
}

test('canceling from a state observer stops before dispatch and consumes no attempt', async () => {
  let dispatched = false;
  const { controller } = createController({
    executePolicy: async (turn) => {
      dispatched = true;
      return policyResult(turn, createPatchDecision());
    },
  });
  controller.subscribe(({ status }) => {
    if (status === 'gathering-context') void controller.cancel();
  });
  await controller.start();
  assert.equal(controller.getState().status, 'canceled');
  assert.equal(dispatched, false);
  assert.equal(controller.getTrace().attempts.length, 0);
});

test('an adapter promise is observed when cancellation happens before the wait is attached', async () => {
  const { controller } = createController({
    executePolicy: async () => {
      void controller.cancel();
      throw new Error('provider rejected after synchronous cancellation');
    },
  });

  await controller.start();
  assert.equal(controller.getState().status, 'canceled');
  await setImmediate();
});

test('review pauses the work clock without restoring consumed time or policy attempts', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1_000 });
  const remaining: number[] = [];
  const { controller, getCommitCount } = createController({
    executePolicy: async (turn) => {
      remaining.push(turn.remainingBudget.milliseconds);
      t.mock.timers.tick(100);
      return policyResult(turn, createPatchOrReadyDecision(turn));
    },
    limits: { maxPolicyAttempts: 3, maxInactivityMs: 150, maxWallTimeMs: 1_000 },
  });

  await controller.start();
  assert.equal(controller.getState().status, 'ready-for-preview');
  t.mock.timers.tick(60_000);
  assert.equal(controller.getState().status, 'ready-for-preview');
  await controller.refine('Check this again');
  const reviewed = controller.getState();
  assert.equal(reviewed.status, 'ready-for-preview');
  assert.equal(reviewed.preview.canRefine, false);
  await controller.refine('No budget for another edit');
  assert.deepEqual(remaining, [1_000, 900, 800]);
  t.mock.timers.tick(60_000);
  assert.equal(controller.getState().status, 'ready-for-preview');
  await controller.apply();
  assert.equal(controller.getState().status, 'committed');
  assert.equal(getCommitCount(), 1);
});

test('canceling a refinement during a read keeps the verified preview and rejects stale Apply', async () => {
  for (const conflict of [false, true]) {
    const reading = Promise.withResolvers<void>();
    const pending = Promise.withResolvers<GraphBuilderReadResult>();
    let matches = true;
    const { controller, getCommitCount } = createController({
      executePolicy: async (turn) =>
        policyResult(
          turn,
          turn.phase === 'editing'
            ? { type: 'request-context', requests: [{ type: 'get-diagnostics' }] }
            : createPatchOrReadyDecision(turn),
        ),
      verifyIdentity: () => ({ matches, currentFingerprint: 'external' }),
      read: async () => {
        reading.resolve();
        return pending.promise;
      },
    });
    await controller.start();
    const refinement = controller.refine('Try another approach');
    await reading.promise;
    matches = !conflict;
    await controller.cancel();
    await refinement;
    const state = controller.getState();
    assert.equal(state.status, conflict ? 'conflicted' : 'ready-for-preview');
    await controller.apply();
    assert.equal(getCommitCount(), conflict ? 0 : 1);
  }
});

for (const pending of ['clarification answer', 'verification result']) {
  test('canceling a refinement wins over a queued ' + pending, async () => {
    const kernel = new FakeKernel();
    const { controller, getCommitCount } = createController({
      kernel,
      executePolicy: async (turn) =>
        policyResult(
          turn,
          turn.draftRevision && pending === 'clarification answer'
            ? { type: 'clarify', question: 'Which format?' }
            : { ...createPatchDecision(turn.draftRevision), complete: true },
        ),
      validateDraft: () => {
        if (kernel.getDraftRevision() === 2) queueMicrotask(() => void controller.cancel());
        return { completeness: 'complete', diagnostics: [], blockingDiagnosticKeys: [] };
      },
    });
    await controller.start();
    await controller.refine('Change the format');
    if (pending === 'clarification answer') {
      const question = controller.getState();
      assert.equal(question.status, 'awaiting-user');
      const answer = controller.resume(question.resumeToken, 'JSON');
      await controller.cancel();
      await answer;
    }

    const restored = controller.getState();
    assert.equal(restored.status, 'ready-for-preview');
    assert.equal(restored.preview.draftRevision, 1);
    assert.equal(kernel.getDraftRevision(), 1);
    assert.doesNotMatch(JSON.stringify(controller.getConversation()), /Change the format|JSON/);
    await controller.apply();
    assert.equal(getCommitCount(), 1);
  });
}

test('a refinement that restores the original graph finishes without a repair or Apply', async () => {
  let calls = 0;
  const { controller, getCommitCount } = createController({
    kernel: new FakeKernel('revert'),
    executePolicy: async (turn) => {
      calls++;
      return policyResult(turn, { ...createPatchDecision(turn.draftRevision), complete: true });
    },
  });
  await controller.start();
  assert.equal(controller.getState().status, 'ready-for-preview');
  await controller.refine('Undo the whole draft');
  assert.equal(controller.getState().status, 'no-change');
  await controller.apply();
  assert.equal(getCommitCount(), 0);
  assert.equal(calls, 2);
});

test('inactivity aborts the pending read and releases the session even if the reader ignores the signal', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1_000 });
  const reading = Promise.withResolvers<AbortSignal>();
  const { controller } = createController({
    executePolicy: async (turn) =>
      policyResult(turn, { type: 'request-context', requests: [{ type: 'get-diagnostics' }] }),
    limits: { maxInactivityMs: 10, maxWallTimeMs: 1_000 },
    read: (_request, { abortSignal }) => {
      reading.resolve(abortSignal);
      return new Promise<never>(() => {});
    },
  });

  const session = controller.start();
  const signal = await reading.promise;
  t.mock.timers.tick(10);
  await session;
  assert.equal(signal.aborted, true);
  assert.equal(controller.getState().status, 'expired');
});

test('failed provider usage is counted and takes budget precedence over the provider error', async () => {
  const metrics: GraphBuilderMetricsEvent[] = [];
  const { controller } = createController({
    executePolicy: async () => {
      throw Object.assign(new Error('provider failed'), {
        usage: {
          completeness: 'complete',
          inputTokens: 11,
          outputTokens: 2,
          costUsd: 0.5,
        },
      });
    },
    limits: { maxInputTokens: 10 },
    metricsSink: { record: (event) => metrics.push(event) },
  });

  await controller.start();
  assert.equal(controller.getState().status, 'budget-exhausted');
  assert.deepEqual(metrics, [
    {
      protocolVersion: GRAPH_BUILDER_METRICS_VERSION,
      outcome: 'budget-exhausted',
      durationMs: metrics[0]!.durationMs,
      policyAttempts: 1,
      repairAttempts: 0,
      inputTokens: 11,
      outputTokens: 2,
      costUsd: 0.5,
      usageCompleteness: 'complete',
    },
  ]);
});

test('partial accounting reserves the remaining allowance without reporting it as measured spend', async () => {
  const budgets: GraphBuilderPolicyTurn['remainingBudget'][] = [];
  const { controller } = createController({
    limits: { maxInputTokens: 200, maxOutputTokens: 100, maxCostUsd: 1 },
    executePolicy: async (turn, _signal, _heartbeat, onDispatch) => {
      budgets.push(turn.remainingBudget);
      // A partial provider response need not repeat the allowance from dispatch.
      onDispatch({
        inputTokens: 100,
        outputTokens: Math.min(60, turn.remainingBudget.outputTokens),
        costUsd: Math.min(0.75, turn.remainingBudget.costUsd),
      });
      return {
        ...policyResult(turn, createPatchOrReadyDecision(turn)),
        usage: { completeness: 'partial', inputTokens: 10 },
      };
    },
  });
  await controller.start();
  assert.equal(budgets[1]!.inputTokens, 190);
  assert.equal(budgets[1]!.outputTokens, 40);
  assert.equal(budgets[1]!.costUsd, 0.25);
  assert.equal(budgets[1]!.costUnknown, true);
  const trace = controller.getTrace();
  assert.equal(trace.usage.costUsd, undefined);
  assert.equal(trace.usage.inputTokens, 20);
  assert.equal(trace.usage.completeness, 'partial');
  assert.deepEqual(
    trace.attempts.map((t) => t.decision),
    ['apply-patch', 'ready'],
  );
  assert.doesNotMatch(JSON.stringify(trace), /graphs\/graph.yaml|Create a text node/);
  assert.equal(controller.getState().status, 'ready-for-preview');
});
test('a zero usage budget prevents the first provider request', async () => {
  let policyCalls = 0;
  const { controller } = createController({
    executePolicy: async (turn) => {
      policyCalls += 1;
      return policyResult(turn, createPatchDecision());
    },
    limits: { maxCostUsd: 0 },
  });

  await controller.start();
  assert.equal(controller.getState().status, 'budget-exhausted');
  assert.equal(policyCalls, 0);
});

for (const stage of ['preflight', 'preview']) {
  test(`a synchronous ${stage} crossing the hard deadline stops before the next action`, async (t) => {
    t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1_000 });
    // Move wall time without dispatching the timer while synchronous work holds the event loop.
    const kernel = new FakeKernel();
    if (stage === 'preview') {
      t.mock.method(kernel, 'getProjectDraftDelta', () => {
        t.mock.timers.setTime(1_100);
        return projectDelta();
      });
    }
    let policyCalls = 0;
    const { controller } = createController({
      kernel,
      buildWorkspaceContext: () => {
        if (stage === 'preflight') t.mock.timers.setTime(1_100);
        return createTestPolicyWorkspace();
      },
      executePolicy: async (turn) => {
        policyCalls++;
        return policyResult(turn, createPatchOrReadyDecision(turn));
      },
      limits: { maxWallTimeMs: 100 },
    });
    await controller.start();
    assert.equal(controller.getState().status, 'expired');
    assert.equal(policyCalls, stage === 'preflight' ? 0 : 2);
  });
}

test('an exactly exhausted known usage budget prevents another provider request', async () => {
  let policyCalls = 0;
  const { controller } = createController({
    executePolicy: async (turn) => {
      policyCalls += 1;
      return {
        ...policyResult(turn, {
          type: 'request-context',
          requests: [{ type: 'get-diagnostics' }],
        }),
        usage: {
          completeness: 'complete',
          inputTokens: 10,
          outputTokens: 1,
          costUsd: 0.5,
        },
      };
    },
    limits: { maxInputTokens: 10 },
  });

  await controller.start();
  assert.equal(controller.getState().status, 'budget-exhausted');
  assert.equal(policyCalls, 1);
});

test('invalid-decision usage is counted before a repair attempt is scheduled', async () => {
  const metrics: GraphBuilderMetricsEvent[] = [];
  let policyCalls = 0;
  const { controller } = createController({
    executePolicy: async () => {
      policyCalls += 1;
      throw Object.assign(new Error('invalid JSON'), {
        code: 'invalid-decision',
        usage: {
          completeness: 'complete',
          inputTokens: 11,
          outputTokens: 2,
          costUsd: 0.5,
        },
      });
    },
    limits: { maxInputTokens: 10 },
    metricsSink: { record: (event) => metrics.push(event) },
  });

  await controller.start();
  assert.equal(controller.getState().status, 'budget-exhausted');
  assert.equal(policyCalls, 1);
  assert.deepEqual(metrics, [
    {
      protocolVersion: GRAPH_BUILDER_METRICS_VERSION,
      outcome: 'budget-exhausted',
      durationMs: metrics[0]!.durationMs,
      policyAttempts: 1,
      repairAttempts: 0,
      inputTokens: 11,
      outputTokens: 2,
      costUsd: 0.5,
      usageCompleteness: 'complete',
    },
  ]);
});

test('invalid provider usage stops editing and is reported as unavailable', async () => {
  const full = { completeness: 'complete', inputTokens: 2, outputTokens: 1, costUsd: 0 } as const;
  for (const usage of [
    { ...full, inputTokens: -1 },
    { ...full, outputTokens: 1.5 },
    { ...full, inputTokens: Number.MAX_SAFE_INTEGER + 1 },
    { ...full, costUsd: NaN },
    { completeness: 'complete', inputTokens: 1 },
    { completeness: 'unavailable', costUsd: 0 },
    { ...full, completeness: 'partial' },
  ] as const) {
    const metrics: GraphBuilderMetricsEvent[] = [];
    const { controller, kernel } = createController({
      executePolicy: async (turn) => ({
        ...policyResult(turn, createPatchDecision()),
        usage,
      }),
      metricsSink: { record: (event) => metrics.push(event) },
    });

    await controller.start();
    assert.equal(sessionFailure(controller).code, 'invalid-policy-usage');
    assert.equal(kernel.getDraftRevision(), 0);
    assert.equal(metrics[0]?.usageCompleteness, 'unavailable');
    assert.equal(metrics[0]?.failureCode, 'invalid-policy-usage');
  }
});

test('a new patch repair replaces stale feedback without echoing invalid paths or provider errors', async () => {
  const turns: GraphBuilderPolicyTurn[] = [];
  const { controller } = createController({
    executePolicy: async (turn) => {
      turns.push(turn);
      if (turns.length === 1) {
        throw Object.assign(new Error('private-provider-message'), {
          code: 'invalid-decision',
          usage: { completeness: 'unavailable' },
        });
      }
      if (turns.length === 2) {
        return policyResult(turn, {
          type: 'request-context',
          requests: [{ type: 'search-node-types', queries: ['private-query'], limit: 51 }],
        });
      }
      if (turns.length === 3) {
        return policyResult(turn, {
          type: 'request-context',
          requests: Array.from({ length: GRAPH_BUILDER_LIMITS.maxDecisionRequests + 1 }, (_, i) => ({
            type: 'search-node-types',
            queries: [String(i)],
            limit: 1,
          })),
        });
      }
      if (turns.length === 4) {
        return policyResult(turn, {
          type: 'apply-patch',
          baseRevision: 0,
          unifiedDiff: '--- a/../private-path\n+++ b/../private-path\n@@ -1 +1 @@\n-before\n+after',
        });
      }
      return policyResult(turn, createPatchOrReadyDecision(turn));
    },
  });

  await controller.start();
  assert.equal(controller.getState().status, 'ready-for-preview');
  assert.deepEqual(
    turns.map((turn) => turn.diagnostics.map((d) => d.ruleId)),
    [
      [],
      ['invalid-policy-decision'],
      ['invalid-policy-decision'],
      ['invalid-policy-decision'],
      ['invalid-unified-diff'],
      [],
    ],
  );
  assert.match(turns[2]!.diagnostics[0]!.message, /requests\[0\]\.limit.*50/);
  assert.match(turns[3]!.diagnostics[0]!.message, /requests.*16/);
  assert.match(turns[4]!.diagnostics[0]!.message, /normalized relative/);
  assert.doesNotMatch(JSON.stringify(turns), /private-provider-message|private-path|private-query/);
});

test('an applied edit resets the consecutive repair budget while retaining total repair accounting', async () => {
  const metrics: GraphBuilderMetricsEvent[] = [];
  let policyCalls = 0;
  const { controller } = createController({
    executePolicy: async (turn) => {
      policyCalls += 1;
      if (policyCalls === 1 || policyCalls === 3) {
        throw Object.assign(new Error('invalid JSON'), {
          code: 'invalid-decision',
          usage: { completeness: 'unavailable' },
        });
      }
      return policyResult(turn, createPatchOrReadyDecision(turn));
    },
    limits: { maxRepairAttempts: 1 },
    metricsSink: { record: (event) => metrics.push(event) },
  });

  await controller.start();
  assert.equal(controller.getState().status, 'ready-for-preview');
  assert.equal(policyCalls, 4);

  await controller.apply();
  assert.equal(controller.getState().status, 'committed');
  assert.equal(metrics[0]?.repairAttempts, 2);
});

test('invalid model decisions exhaust the repair budget without mutating the draft', async () => {
  let policyCalls = 0;
  const { controller, kernel } = createController({
    executePolicy: async () => {
      policyCalls += 1;
      throw Object.assign(new Error('invalid JSON'), {
        code: 'invalid-decision',
        usage: { completeness: 'unavailable' },
      });
    },
    limits: { maxRepairAttempts: 1 },
  });

  await controller.start();
  assert.equal(controller.getState().status, 'budget-exhausted');
  assert.equal(policyCalls, 2);
  assert.equal(kernel.getDraftRevision(), 0);
});

test('invalid terminal transitions provide a deterministic repair diagnostic', async () => {
  let policyCalls = 0;
  const { controller } = createController({
    executePolicy: async (turn) => {
      policyCalls += 1;
      if (policyCalls === 1) {
        return policyResult(turn, {
          type: 'ready',
          summary: 'Ready.',
        });
      }
      assert.ok(turn.diagnostics.some((diagnostic) => diagnostic.ruleId === 'ready-without-draft-changes'));
      return policyResult(turn, {
        type: 'no-change',
        summary: 'The graph already satisfies the request.',
      });
    },
  });

  await controller.start();
  assert.equal(controller.getState().status, 'no-change');
  assert.equal(policyCalls, 2);
});

test('final validation results are runtime-validated before preview', async () => {
  const { controller } = createController({
    executePolicy: async (turn) => policyResult(turn, createPatchOrReadyDecision(turn)),
    validateDraft: () =>
      ({
        completeness: 'complete',
        diagnostics: undefined,
        blockingDiagnosticKeys: [],
      }) as unknown as GraphValidationResult,
  });

  await controller.start();
  assert.equal(sessionFailure(controller).code, 'validation-failed');
});

test('deterministic preview summaries use exact totals when delta details are truncated', async (t) => {
  const kernel = new FakeKernel();
  t.mock.method(kernel, 'getProjectDraftDelta', () =>
    projectDelta({
      ...delta(),
      addedNodeCount: 100,
      removedNodeCount: 0,
      updatedNodeCount: 0,
      addedConnectionCount: 99,
      removedConnectionCount: 0,
      truncated: true,
    }),
  );
  const { controller } = createController({
    kernel,
    executePolicy: async (turn) => {
      if (turn.draftRevision > 0) {
        return policyResult(turn, {
          type: 'ready',
          summary: 'I ran the graph and verified one change.',
        });
      }
      return policyResult(turn, createPatchDecision(turn.draftRevision));
    },
  });

  await controller.start();
  const state = controller.getState();
  assert.equal(state.status, 'ready-for-preview');
  assert.equal(state.preview.summary, '100 nodes added, 99 connections added in 1 graph.');
});

test('reads with the wrong ID, index, draft revision or an invalid payload cannot reach the policy', async () => {
  for (const invalid of [{ requestId: 'wrong' }, { requestIndex: 1 }, { observedDraftRevision: 1 }, { payload: NaN }]) {
    let policyCalls = 0;
    const { controller } = createController({
      executePolicy: async (turn) => {
        policyCalls++;
        return policyResult(turn, { type: 'request-context', requests: [{ type: 'get-diagnostics' }] });
      },
      read: async (_request, context) => ({ ...readResult(context), ...invalid }),
    });
    await controller.start();
    assert.equal(
      sessionFailure(controller).code,
      'payload' in invalid ? 'invalid-read-result' : 'mismatched-read-result',
      Object.keys(invalid)[0],
    );
    assert.equal(policyCalls, 1);
  }
});

test('oversized policy turns exhaust the preflight budget without calling the provider', async () => {
  const metrics: GraphBuilderMetricsEvent[] = [];
  let policyCalls = 0;
  const { controller } = createController({
    executePolicy: async (turn) => {
      policyCalls += 1;
      return policyResult(turn, createPatchDecision());
    },
    limits: { maxPolicyTurnBytes: 700, maxTranscriptBytes: 200 },
    metricsSink: { record: (event) => metrics.push(event) },
    request: 'x'.repeat(650),
  });

  await controller.start();
  assert.equal(controller.getState().status, 'budget-exhausted');
  assert.equal(policyCalls, 0);
  assert.equal(metrics.length, 1);
  assert.equal(metrics[0]!.policyAttempts, 0);
});

test('session limits reject unsafe timers and payload limits the policy transport cannot carry', () => {
  assert.throws(
    () =>
      createController({
        executePolicy: async (turn) => policyResult(turn, createPatchDecision()),
        limits: { maxWallTimeMs: 2_147_483_648 },
      }),
    /supported timer range/,
  );
  assert.throws(
    () =>
      createController({
        executePolicy: async (turn) => policyResult(turn, createPatchDecision()),
        limits: { maxPolicyTurnBytes: 300_000 },
      }),
    /portable protocol payload limit/,
  );
});

test('repeated single reads and alternating read loops warn once before stopping', async () => {
  for (const pattern of [[0], [0, 100]]) {
    const turns: GraphBuilderPolicyTurn[] = [];
    const { controller } = createController({
      executePolicy: async (turn) => {
        const startOffset = pattern[turns.length % pattern.length]!;
        turns.push(turn);
        return policyResult(turn, {
          type: 'request-context',
          requests: [{ type: 'read-virtual-document', path: 'graphs/main.yaml', startOffset }],
        });
      },
    });
    await controller.start();
    assert.equal(sessionFailure(controller).code, 'context-stalled');
    assert.equal(turns.length, pattern.length * 3);
    assert.equal(
      turns.findIndex((turn) => turn.diagnostics.some((d) => d.ruleId === 'repeated-read')),
      pattern.length * 2,
    );
  }
});

test('a new payload for the same read is progress', async () => {
  let reads = 0;
  const { controller } = createController({
    executePolicy: async (turn) =>
      policyResult(
        turn,
        reads < 3
          ? { type: 'request-context', requests: [{ type: 'get-diagnostics' }] }
          : createPatchOrReadyDecision(turn),
      ),
    read: async (_request, context) => readResult(context, { count: ++reads }),
  });
  await controller.start();
  assert.equal(controller.getState().status, 'ready-for-preview');
  assert.equal(reads, 3);
});

test('a repeated-read warning can displace a large result without exhausting the session', async () => {
  async function run(maxPolicyTurnBytes: number) {
    const turns: GraphBuilderPolicyTurn[] = [];
    const { controller } = createController({
      limits: { maxPolicyTurnBytes, maxTranscriptBytes: 1500 },
      read: async (_request, context) => readResult(context, { content: '界'.repeat(4000) }),
      executePolicy: async (turn) => {
        turns.push(turn);
        return policyResult(
          turn,
          turns.length < 3
            ? { type: 'request-context', requests: [{ type: 'get-diagnostics' }] }
            : createPatchOrReadyDecision(turn),
        );
      },
    });
    await controller.start();
    assert.equal(controller.getState().status, 'ready-for-preview');
    return turns[2]!;
  }

  const full = await run(32000);
  assert.equal(full.contextResults[0]?.status, 'ok');
  // Leave room for the result or the new warning, but not both.
  const limit = Buffer.byteLength(JSON.stringify(full)) - 100;
  const constrained = await run(limit);
  assert.ok(Buffer.byteLength(JSON.stringify(constrained)) <= limit);
  assert.equal(constrained.contextResults[0]?.status, 'failed');
  assert.ok(constrained.diagnostics.some((d) => d.ruleId === 'repeated-read'));
});

test('transcript compaction keeps a digest identity for every earlier decision and read', async () => {
  const turns: GraphBuilderPolicyTurn[] = [];
  let policyCalls = 0;
  const { controller } = createController({
    executePolicy: async (turn) => {
      turns.push(structuredClone(turn));
      policyCalls += 1;
      return policyResult(
        turn,
        policyCalls <= 4
          ? {
              type: 'request-context',
              requests: [{ type: 'read-virtual-document', path: 'graphs/main.yaml', startOffset: policyCalls * 1200 }],
            }
          : createPatchOrReadyDecision(turn),
      );
    },
    limits: {
      maxPolicyTurnBytes: 20_000,
      maxTranscriptBytes: 2_400,
    },
    read: async (_request, context) => readResult(context, { content: 'x'.repeat(1_200) }),
  });

  await controller.start();
  assert.equal(controller.getState().status, 'ready-for-preview');
  const finalTurn = turns.at(-1)!;
  assert.equal(finalTurn.contextMode, 'compacted');
  assert.equal(finalTurn.transcript.length, 10);
  assert.ok(finalTurn.transcript.some((item) => item.type === 'compacted'));
  for (const earlierTurn of turns.slice(0, -1)) {
    assert.equal(finalTurn.transcript.filter((item) => item.turnId === earlierTurn.turnId).length, 2);
  }
});

test('oversized clarification answers are rejected before another provider attempt', async () => {
  let policyCalls = 0;
  const { controller } = createController({
    executePolicy: async (turn) => {
      policyCalls += 1;
      return policyResult(turn, { type: 'clarify', question: 'Describe the format.' });
    },
  });

  await controller.start();
  const awaiting = controller.getState();
  assert.equal(awaiting.status, 'awaiting-user');
  await controller.resume(awaiting.resumeToken, 'x'.repeat(GRAPH_BUILDER_LIMITS.maxStringLength + 1));
  const failure = sessionFailure(controller);
  assert.equal(failure.code, 'invalid-resume');
  assert.equal(
    failure.userMessage,
    `Clarification answers are limited to ${GRAPH_BUILDER_LIMITS.maxStringLength.toString(10)} characters.`,
  );
  assert.equal(policyCalls, 1);
});

test('oversized graph-building requests use an invariant failure message before provider execution', async () => {
  let policyCalls = 0;
  const { controller } = createController({
    executePolicy: async (turn) => {
      policyCalls += 1;
      return policyResult(turn, createPatchDecision());
    },
    request: 'x'.repeat(GRAPH_BUILDER_LIMITS.maxStringLength + 1),
  });

  await controller.start();
  const failure = sessionFailure(controller);
  assert.equal(failure.code, 'invalid-request');
  assert.equal(
    failure.userMessage,
    `Graph-building requests are limited to ${GRAPH_BUILDER_LIMITS.maxStringLength.toString(10)} characters.`,
  );
  assert.equal(policyCalls, 0);
});

test('a backward wall clock cannot increase the budget or report negative durations', async (t) => {
  let now = 1_000;
  t.mock.method(Date, 'now', () => now);
  const metrics: GraphBuilderMetricsEvent[] = [];
  const remaining: number[] = [];
  const { controller } = createController({
    executePolicy: async (turn) => {
      remaining.push(turn.remainingBudget.milliseconds);
      return policyResult(turn, createPatchOrReadyDecision(turn));
    },
    limits: { maxWallTimeMs: 1_000 },
    metricsSink: { record: (event) => metrics.push(event) },
  });
  now = 0;
  await controller.start();
  await controller.apply();
  assert.equal(controller.getState().status, 'committed');
  assert.deepEqual(remaining, [1_000, 1_000]);
  assert.deepEqual(
    metrics.map((event) => event.durationMs),
    [0],
  );
});

test('late verification cannot preview or apply a canceled or superseded draft', async () => {
  for (const change of ['cancel', 'during', 'after']) {
    const started = Promise.withResolvers<AbortSignal>();
    const result = Promise.withResolvers<{ status: 'passed'; count: number }>();
    const kernel = new FakeKernel();
    const { controller, getCommitCount } = createController({
      kernel,
      executePolicy: async (turn) => policyResult(turn, createPatchOrReadyDecision(turn)),
      verifyExamples: (_, signal) => {
        started.resolve(signal);
        return result.promise;
      },
    });
    const session = controller.start();
    const signal = await started.promise;
    const advance = () =>
      kernel.applyDocumentPatch({ patchId: 'another', expectedDraftRevision: 1, unifiedDiff: 'new edit' });
    if (change === 'cancel') {
      await controller.cancel();
      assert.equal(signal.aborted, true);
      await session;
    }
    if (change === 'during') advance();
    result.resolve({ status: 'passed', count: 1 });
    await session;
    if (change === 'after') {
      assert.equal(controller.getState().status, 'ready-for-preview');
      advance();
    }
    await controller.apply();
    assert.equal(getCommitCount(), 0);
    if (change === 'cancel') assert.equal(controller.getState().status, 'canceled');
    else assert.equal(sessionFailure(controller).code, change === 'after' ? 'stale-preview' : 'stale-verification');
  }
});
