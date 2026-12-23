import assert from 'node:assert/strict';
import test from 'node:test';
import * as YAML from 'yaml';
import {
  createBuiltInRegistry,
  type GraphId,
  type NodeId,
  type PortId,
  type ProjectId,
} from '@valerypopoff/rivet2-core';
import { createGraphBuilderAuthoringCatalog } from './authoringCatalog.js';
import { createAppGraphBuilderAuthoringSemantics } from './authoringSemantics.js';
import { captureGraphBuilderEditScope } from './editScope.js';
import {
  type ComposeDecision,
  type GraphBuilderAuthoringProject,
  type GraphDiagnostic,
} from '../../domain/graphBuilder/index.js';
import {
  createVirtualGraphWorkspace,
  getVirtualGraphDocumentPath,
  shouldProtectVirtualGraphSecretField,
  type VirtualGraphPolicyWorkspaceContext,
  VirtualGraphWorkspaceError,
} from './virtualGraphWorkspace.js';

const activeGraphId = 'active/graph' as GraphId;

function project(
  options: {
    title?: string;
    text?: string;
    headers?: unknown[];
  } = {},
): GraphBuilderAuthoringProject {
  return {
    metadata: {
      id: 'project' as ProjectId,
      title: 'Virtual workspace test',
      description: '',
      mainGraphId: activeGraphId,
    },
    graphs: {
      [activeGraphId]: {
        metadata: {
          id: activeGraphId,
          name: 'Active graph',
          description: 'Preserved graph metadata',
        },
        nodes: [
          {
            id: 'node-1' as NodeId,
            type: 'text',
            title: options.title ?? 'Before',
            description: 'Preserved node envelope',
            visualData: {
              x: 10,
              y: 20,
              width: 320,
              color: { border: '#111111', bg: '#eeeeee' },
            },
            data: {
              text: options.text ?? 'keep',
              apiKey: 'super-secret-value',
              apiKeySource: 'environment',
              apiKeyEnvVarName: 'OPENAI_API_KEY',
              programmaticName: 'llm-provider',
              useApiKeyInput: false,
              password: '',
              headers: options.headers ?? [],
              nested: {
                token: 'nested-secret-value',
              },
            },
            variants: [{ id: 'variant-1', data: { text: 'variant' } }],
          },
        ],
        connections: [],
        customGraphField: {
          retained: true,
        },
      } as GraphBuilderAuthoringProject['graphs'][GraphId],
    },
  };
}

function oneLineReplacementDiff(input: {
  contents: string;
  path: string;
  select: (line: string) => boolean;
  replace: (line: string) => string;
  lineEndings?: '\n' | '\r\n';
}): string {
  const lines = input.contents.endsWith('\n') ? input.contents.slice(0, -1).split('\n') : input.contents.split('\n');
  const index = lines.findIndex(input.select);
  assert.notEqual(index, -1, 'expected source line in canonical virtual document');
  const before = lines[index]!;
  const after = input.replace(before);
  assert.notEqual(after, before, 'replacement must change the selected source line');
  const eol = input.lineEndings ?? '\n';
  return [
    `--- a/${input.path}`,
    `+++ b/${input.path}`,
    `@@ -${index + 1},1 +${index + 1},1 @@`,
    `-${before}`,
    `+${after}`,
    '',
  ].join(eol);
}

function titleDiff(
  workspace: ReturnType<typeof createVirtualGraphWorkspace>,
  title: string,
  lineEndings?: '\n' | '\r\n',
): string {
  const path = getVirtualGraphDocumentPath(activeGraphId);
  return oneLineReplacementDiff({
    contents: workspace.readDocument(path).contents,
    path,
    select: (line) => line.includes('title: Before'),
    replace: (line) => line.replace('title: Before', `title: ${title}`),
    lineEndings,
  });
}

test('selection protects the whole normalized candidate including crossing wires and changes beyond the delta sample', () => {
  const base = project();
  const graph = base.graphs[activeGraphId]!;
  for (let i = 0; i < 65; i++) {
    graph.nodes.push({
      ...structuredClone(graph.nodes[0]!),
      id: `node-${i + 2}` as NodeId,
      title: `Neighbor ${i}`,
      data: { text: '' },
    });
  }
  const selected = graph.nodes.slice(0, -1).map((node) => node.id);
  const wire = {
    outputNodeId: selected[0]!,
    outputId: 'output' as PortId,
    inputNodeId: graph.nodes.at(-1)!.id,
    inputId: 'text' as PortId,
  };
  graph.connections.push(wire);
  const scope = captureGraphBuilderEditScope(base, activeGraphId, { kind: 'selected-nodes', nodeIds: selected });
  selected.push(wire.inputNodeId); // later selection changes cannot expand the grant
  const workspace = createVirtualGraphWorkspace({ project: base, scope });
  const context = workspace.getPolicyWorkspaceContext(activeGraphId);
  assert.equal(context.documents[0]!.access, 'selected-nodes');
  assert.equal(context.overview.selectedNodeCount, 65);
  const path = context.activeDocumentPath;
  const source = workspace.readDocument(path).contents;
  const forged = structuredClone(base);
  for (const node of forged.graphs[activeGraphId]!.nodes) node.title = 'Changed';
  assert.equal(scope.permits(forged), false);
  forged.graphs[activeGraphId]!.nodes.at(-1)!.title = 'Neighbor 64';
  assert.equal(scope.permits(forged), true);
  const nodes = forged.graphs[activeGraphId]!.nodes;
  const original = nodes[1]!;
  nodes[1] = { ...original, type: 'number' };
  assert.equal(scope.permits(forged), false);
  nodes.splice(1, 1);
  assert.equal(scope.permits(forged), false);
  nodes.splice(1, 0, original);
  forged.graphs[activeGraphId]!.connections.length = 0;
  assert.equal(scope.permits(forged), false);

  assert.throws(
    () => captureGraphBuilderEditScope(base, activeGraphId, { kind: 'selected-nodes', nodeIds: [] }),
    /selected nodes/u,
  );
  assert.throws(
    () => captureGraphBuilderEditScope(base, activeGraphId, { kind: 'additional-graphs', graphIds: [activeGraphId] }),
    /additional graph/u,
  );
  const rejected = createVirtualGraphWorkspace({
    project: base,
    scope,
    normalizeCandidate: ({ candidate }) => {
      candidate.graphs[activeGraphId]!.nodes.at(-1)!.visualData.x++;
      return candidate;
    },
  });
  const patch = { patchId: 'change-selected', expectedDraftRevision: 0, unifiedDiff: titleDiff(workspace, 'Allowed') };
  const result = rejected.applyUnifiedDiff(patch);
  assert.equal(result.disposition, 'rejected');
  assert.equal(result.diagnostics[0]!.ruleId, 'outside-edit-scope');
  assert.deepEqual(rejected.getDraft(), base);
  assert.equal(workspace.applyUnifiedDiff(patch).disposition, 'applied');
  assert.equal(workspace.getDraft().graphs[activeGraphId]!.nodes[0]!.title, 'Allowed');
  assert.notEqual(workspace.readDocument(path).contents, source);
});

test('virtual graph documents are deterministic, full-fidelity, and reveal only inert secret-like configuration', () => {
  const first = createVirtualGraphWorkspace({ project: project() });
  const second = createVirtualGraphWorkspace({ project: project() });
  const path = getVirtualGraphDocumentPath(activeGraphId);
  const document = first.readDocument(path);
  const repeated = second.readDocument(path);

  assert.equal(path, 'graphs/active%2Fgraph.yaml');
  assert.equal(document.contents, repeated.contents);
  assert.equal(document.digest, repeated.digest);
  assert.match(document.contents, /^version: 1\n/u);
  assert.match(document.contents, /customGraphField:/u);
  assert.match(document.contents, /\$graphBuilderSecret: host-secret:fnv1a64:/u);
  assert.doesNotMatch(document.contents, /super-secret-value|nested-secret-value/u);
  assert.match(document.contents, /apiKeySource: environment/u);
  assert.match(document.contents, /apiKeyEnvVarName: OPENAI_API_KEY/u);
  assert.match(document.contents, /programmaticName: llm-provider/u);
  assert.match(document.contents, /useApiKeyInput: false/u);
  assert.match(document.contents, /password: ""/u);
  assert.match(document.contents, /headers: \[\]/u);

  const draft = first.getDraft();
  const node = draft.graphs[activeGraphId]!.nodes[0]!;
  assert.equal((node.data as Record<string, unknown>).apiKey, 'super-secret-value');

  const context = first.getPolicyWorkspaceContext(activeGraphId);
  const controllerContext: VirtualGraphPolicyWorkspaceContext = context;
  assert.equal(controllerContext.activeDocumentPath, path);
  assert.deepEqual(Object.keys(context).sort(), [
    'activeDocument',
    'activeDocumentPath',
    'delta',
    'documents',
    'overview',
    'version',
  ]);
  assert.deepEqual(context.delta, { graphDeltas: [] });
  assert.equal(context.version, 1);
  assert.equal(context.activeDocumentPath, path);
  assert.equal(context.documents[0]?.name, 'Active graph');
  assert.equal(context.documents[0]?.totalLines, document.totalLineCount);
  assert.equal(context.activeDocument.content, document.contents);
  assert.equal(context.activeDocument.endLine, document.totalLineCount);
  assert.equal(context.activeDocument.truncated, false);

  const protectedHeaders = createVirtualGraphWorkspace({
    project: project({ headers: [{ Authorization: 'Bearer header-secret' }] }),
  }).readDocument(path);
  assert.doesNotMatch(protectedHeaders.contents, /Bearer header-secret/u);
  assert.match(protectedHeaders.contents, /headers:\n\s+\$graphBuilderSecret:/u);
});

test('secret protection is value-aware for safe LLM lookup policy fields and inert defaults', () => {
  const secretName = (key: string) =>
    ['apikey', 'credential', 'headers', 'password', 'privatekey', 'token'].some((fragment) =>
      key
        .toLowerCase()
        .replace(/[^a-z0-9]/gu, '')
        .includes(fragment),
    );

  assert.equal(shouldProtectVirtualGraphSecretField('apiKey', 'actual-key', secretName), true);
  assert.equal(shouldProtectVirtualGraphSecretField('headers', [{ Authorization: 'secret' }], secretName), true);
  assert.equal(shouldProtectVirtualGraphSecretField('headers', [], secretName), false);
  assert.equal(shouldProtectVirtualGraphSecretField('includeHeaders', true), false);
  assert.equal(shouldProtectVirtualGraphSecretField('includeHeaders', 'secret'), true);
  assert.equal(shouldProtectVirtualGraphSecretField('password', '', secretName), false);
  assert.equal(shouldProtectVirtualGraphSecretField('token', null, secretName), false);
  assert.equal(shouldProtectVirtualGraphSecretField('apiKeySource', 'environment', secretName), false);
  assert.equal(shouldProtectVirtualGraphSecretField('apiKeyEnvVarName', 'OPENAI_API_KEY', secretName), false);
  assert.equal(shouldProtectVirtualGraphSecretField('apiKeyProgrammaticName', 'provider', secretName), false);
  assert.equal(shouldProtectVirtualGraphSecretField('useApiKeyInput', true, secretName), false);
  assert.equal(shouldProtectVirtualGraphSecretField('useApiKeyInput', false, secretName), false);
  assert.equal(shouldProtectVirtualGraphSecretField('useApiKeyInput', 'actual-key', secretName), true);
  assert.equal(shouldProtectVirtualGraphSecretField('credentialSource', 'opaque-plugin-secret', secretName), true);
  assert.equal(shouldProtectVirtualGraphSecretField('privateKeySource', 'opaque-plugin-secret', secretName), true);
  assert.equal(shouldProtectVirtualGraphSecretField('tokenEnvVarName', 'opaque-plugin-secret', secretName), true);
  assert.equal(shouldProtectVirtualGraphSecretField('apiKey', 123, secretName), true);
  assert.equal(shouldProtectVirtualGraphSecretField('apiKey', false, secretName), true);
  assert.equal(shouldProtectVirtualGraphSecretField('opaqueToken', 'plugin-secret'), true);
  assert.equal(shouldProtectVirtualGraphSecretField('maxTokens', 32_768, secretName), true);
  assert.equal(shouldProtectVirtualGraphSecretField('maxTokens', 32_768), false);
});

test('numeric and boolean secret-like values remain host-owned while explicit input-policy flags stay editable', () => {
  const inputProject = project();
  Object.assign(inputProject.graphs[activeGraphId]!.nodes[0]!.data as Record<string, unknown>, {
    credential: false,
    numericToken: 12_345,
    privateKeySource: 'opaque-plugin-secret',
    useCredentialInput: false,
  });
  const workspace = createVirtualGraphWorkspace({ project: inputProject });
  const path = getVirtualGraphDocumentPath(activeGraphId);
  const contents = workspace.readDocument(path).contents;

  assert.doesNotMatch(contents, /numericToken: 12345|credential: false|opaque-plugin-secret/u);
  assert.match(contents, /numericToken:\n\s+\$graphBuilderSecret:/u);
  assert.match(contents, /credential:\n\s+\$graphBuilderSecret:/u);
  assert.match(contents, /privateKeySource:\n\s+\$graphBuilderSecret:/u);
  assert.match(contents, /useCredentialInput: false/u);

  const restoredData = workspace.getDraft().graphs[activeGraphId]!.nodes[0]!.data as Record<string, unknown>;
  assert.equal(restoredData.numericToken, 12_345);
  assert.equal(restoredData.credential, false);
});

test('exact unified diffs apply atomically, preserve raw fields and secrets, and replay idempotently', () => {
  let normalizationCalls = 0;
  let validationCalls = 0;
  const workspace = createVirtualGraphWorkspace({
    project: project(),
    normalizeCandidate: ({ candidate, changedGraphIds }) => {
      normalizationCalls += 1;
      assert.deepEqual(changedGraphIds, [activeGraphId]);
      return candidate;
    },
    validateCandidate: ({ candidate, changedGraphIds }) => {
      validationCalls += 1;
      assert.equal(candidate.graphs[activeGraphId]!.nodes[0]!.title, 'After');
      assert.deepEqual(changedGraphIds, [activeGraphId]);
      return {
        completeness: 'complete',
        diagnostics: [],
        blockingDiagnosticKeys: [],
      };
    },
  });
  const path = getVirtualGraphDocumentPath(activeGraphId);
  const beforeDigest = workspace.readDocument(path).digest;
  const unifiedDiff = titleDiff(workspace, 'After', '\r\n');
  const applied = workspace.applyDocumentPatch({
    patchId: 'patch-1',
    expectedDraftRevision: 0,
    unifiedDiff,
  });

  assert.equal(applied.disposition, 'applied');
  assert.equal(applied.baseRevision, 0);
  assert.equal(applied.draftRevision, 1);
  assert.equal(applied.delta.graphDeltas[0]?.graphId, activeGraphId);
  assert.equal(applied.delta.graphDeltas[0]?.updatedNodes[0]?.nodeId, 'node-1');
  assert.equal(workspace.getDraftRevision(), 1);
  assert.equal(workspace.hasDraftChanges(), true);
  assert.deepEqual(workspace.getProjectDraftDelta(), applied.delta);
  assert.equal(normalizationCalls, 1);
  assert.equal(validationCalls, 1);

  const node = workspace.getDraft().graphs[activeGraphId]!.nodes[0]!;
  assert.equal(node.title, 'After');
  assert.equal((node.data as Record<string, unknown>).apiKey, 'super-secret-value');
  assert.notEqual(workspace.readDocument(path).digest, beforeDigest);

  const replayed = workspace.applyUnifiedDiff({
    patchId: 'patch-1',
    expectedDraftRevision: 0,
    unifiedDiff,
  });
  assert.equal(replayed.disposition, 'replayed');
  assert.equal(replayed.original.disposition, 'applied');
  assert.equal(normalizationCalls, 1);
  assert.equal(validationCalls, 1);

  assert.throws(
    () =>
      workspace.applyUnifiedDiff({
        patchId: 'patch-1',
        expectedDraftRevision: 1,
        unifiedDiff: unifiedDiff.replace('After', 'Different'),
      }),
    (error: unknown) => error instanceof VirtualGraphWorkspaceError && error.code === 'patch-identity-content-mismatch',
  );
});

test('full-document replacement uses the same atomic transaction and patch identity ledger', () => {
  let validationCalls = 0;
  const workspace = createVirtualGraphWorkspace({
    project: project(),
    validateCandidate: () => {
      validationCalls += 1;
      return {
        completeness: 'complete',
        diagnostics: [],
        blockingDiagnosticKeys: [],
      };
    },
  });
  const path = getVirtualGraphDocumentPath(activeGraphId);
  const replacementContents = workspace.readDocument(path).contents.replace('title: Before', 'title: Replaced');
  const replacement = {
    patchId: 'replacement-1',
    expectedDraftRevision: 0,
    path,
    contents: replacementContents,
  };

  const applied = workspace.replaceDocument(replacement);
  assert.equal(applied.disposition, 'applied');
  assert.equal(workspace.getDraftRevision(), 1);
  assert.equal(workspace.getDraft().graphs[activeGraphId]!.nodes[0]!.title, 'Replaced');
  assert.equal(
    (workspace.getDraft().graphs[activeGraphId]!.nodes[0]!.data as Record<string, unknown>).apiKey,
    'super-secret-value',
  );
  assert.equal(validationCalls, 1);

  const replayed = workspace.replaceDocument(replacement);
  assert.equal(replayed.disposition, 'replayed');
  assert.equal(replayed.original.disposition, 'applied');
  assert.equal(validationCalls, 1);

  assert.throws(
    () =>
      workspace.applyUnifiedDiff({
        patchId: replacement.patchId,
        expectedDraftRevision: 0,
        unifiedDiff: titleDiff(createVirtualGraphWorkspace({ project: project() }), 'Other'),
      }),
    (error: unknown) => error instanceof VirtualGraphWorkspaceError && error.code === 'patch-identity-content-mismatch',
  );
});

test('a replacement can omit protected fields but cannot change them or omit an editable list', () => {
  const base = project();
  const graph = base.graphs[activeGraphId]!;
  Object.assign(graph.metadata!, { apiKey: 'private-header-secret' });
  const path = getVirtualGraphDocumentPath(activeGraphId);
  const workspace = createVirtualGraphWorkspace({
    project: base,
    scope: captureGraphBuilderEditScope(base, activeGraphId),
  });
  const {
    version,
    graph: { nodes, connections },
  } = YAML.parse(workspace.readDocument(path).contents);
  nodes[0].title = 'Replaced';
  const edit = (patchId: string, fields: object) =>
    workspace.replaceDocument({
      path,
      patchId,
      expectedDraftRevision: workspace.getDraftRevision(),
      contents: YAML.stringify({ version, graph: { nodes, connections, ...fields } }),
    });
  for (const [key, value] of Object.entries({ id: 'other', name: 'Renamed', description: 'private-edit' })) {
    const blocked = edit(key, { metadata: { [key]: value } });
    assert.equal(blocked.disposition, 'rejected');
    assert.ok(blocked.diagnostics[0]!.message.includes('graph.metadata.' + key));
    assert.doesNotMatch(JSON.stringify(blocked), /private-edit|private-header-secret/);
  }
  assert.equal(edit('custom', { customGraphField: { retained: false } }).disposition, 'rejected');
  for (const key of ['nodes', 'connections']) assert.equal(edit(key, { [key]: undefined }).disposition, 'rejected');
  assert.deepEqual(workspace.getDraft(), base);
  for (const header of [{ metadata: { id: activeGraphId } }, {}]) {
    nodes[0].title += '!';
    assert.equal(edit(nodes[0].title, header).disposition, 'applied');
    const expected = structuredClone(base);
    expected.graphs[activeGraphId]!.nodes[0]!.title = nodes[0].title;
    assert.deepEqual(workspace.getDraft(), expected);
  }
});

test('full-document parsing accepts the complete valid ChartNode envelope', () => {
  const inputProject = project();
  Object.assign(inputProject.graphs[activeGraphId]!.nodes[0]!, {
    disabled: false,
    isConditional: true,
    isSplitRun: true,
    isSplitSequential: false,
    splitRunMax: 20,
    splitRunConcurrency: 4,
  });
  inputProject.graphs[activeGraphId]!.nodes[0]!.visualData.zIndex = 3;
  const workspace = createVirtualGraphWorkspace({ project: inputProject });
  const path = getVirtualGraphDocumentPath(activeGraphId);
  const replacement = workspace.replaceDocument({
    patchId: 'complete-node-envelope',
    expectedDraftRevision: 0,
    path,
    contents: workspace.readDocument(path).contents.replace('title: Before', 'title: After'),
  });

  assert.equal(replacement.disposition, 'applied');
  const node = workspace.getDraft().graphs[activeGraphId]!.nodes[0]!;
  assert.equal(node.title, 'After');
  assert.equal(node.isSplitRun, true);
  assert.equal(node.splitRunConcurrency, 4);
  assert.equal(node.visualData.zIndex, 3);
});

test('full-document parsing rejects malformed nodes and connections atomically', () => {
  const cases: ReadonlyArray<{
    name: string;
    replace: (contents: string) => string;
    expected: RegExp;
  }> = [
    {
      name: 'unquoted If Else port',
      replace: (contents) =>
        contents.replace(
          'connections: []',
          'connections: [{outputNodeId: source, outputId: output, inputNodeId: switch, inputId: true}]',
        ),
      expected: /invalid connection at index 0.*Quote IDs/u,
    },
    {
      name: 'description',
      replace: (contents) => contents.replace('description: Preserved node envelope', 'description: 42'),
      expected: /"description" must be a string/u,
    },
    {
      name: 'boolean flag',
      replace: (contents) =>
        contents.replace(
          /^(\s*)description: Preserved node envelope$/mu,
          (_line, indentation: string) =>
            `${indentation}description: Preserved node envelope\n${indentation}disabled: "false"`,
        ),
      expected: /"disabled" must be a boolean/u,
    },
    {
      name: 'split bound',
      replace: (contents) =>
        contents.replace(
          /^(\s*)description: Preserved node envelope$/mu,
          (_line, indentation: string) =>
            `${indentation}description: Preserved node envelope\n${indentation}splitRunMax: 0`,
        ),
      expected: /"splitRunMax" must be a positive safe integer/u,
    },
    {
      name: 'visual width',
      replace: (contents) => contents.replace('width: 320', 'width: -1'),
      expected: /"visualData.width" must be a positive finite safe number/u,
    },
    {
      name: 'visual color',
      replace: (contents) => contents.replace('bg: "#eeeeee"', 'bg: 42'),
      expected: /"visualData.color"/u,
    },
    {
      name: 'variant',
      replace: (contents) => contents.replace('id: variant-1', 'id: ""'),
      expected: /"variants\[0\]"/u,
    },
  ];

  for (const [index, testCase] of cases.entries()) {
    const workspace = createVirtualGraphWorkspace({ project: project() });
    const path = getVirtualGraphDocumentPath(activeGraphId);
    const original = workspace.readDocument(path).contents;
    const edited = testCase.replace(original);
    assert.notEqual(edited, original, `fixture replacement failed for ${testCase.name}`);

    const result = workspace.replaceDocument({
      patchId: `malformed-envelope-${index}`,
      expectedDraftRevision: 0,
      path,
      contents: edited,
    });

    assert.equal(result.disposition, 'rejected', testCase.name);
    assert.match(result.diagnostics[0]!.message, testCase.expected, testCase.name);
    assert.equal(workspace.getDraftRevision(), 0, testCase.name);
    assert.equal(workspace.readDocument(path).contents, original, testCase.name);
  }
});

test('syntax, revision, path, and exact-context failures reject without mutating the draft', () => {
  const workspace = createVirtualGraphWorkspace({ project: project() });
  const path = getVirtualGraphDocumentPath(activeGraphId);
  const original = workspace.readDocument(path);

  const stale = workspace.applyUnifiedDiff({
    patchId: 'stale',
    expectedDraftRevision: 1,
    unifiedDiff: titleDiff(workspace, 'After'),
  });
  assert.equal(stale.disposition, 'rejected');
  assert.equal(stale.draftRevision, 0);

  const staleReplacement = workspace.replaceDocument({
    patchId: 'stale-replacement',
    expectedDraftRevision: 1,
    path,
    contents: original.contents.replace('title: Before', 'title: After'),
  });
  assert.equal(staleReplacement.disposition, 'rejected');
  assert.equal(staleReplacement.draftRevision, 0);

  const staleContextDiff = titleDiff(workspace, 'After').replace(/^-(\s*)title: Before$/mu, '-$1title: Stale');
  const staleContext = workspace.applyUnifiedDiff({
    patchId: 'stale-context',
    expectedDraftRevision: 0,
    unifiedDiff: staleContextDiff,
  });
  assert.equal(staleContext.disposition, 'rejected');
  assert.match(staleContext.diagnostics[0]!.message, /does not exactly match/u);

  const shifted = workspace.applyUnifiedDiff({
    patchId: 'shifted',
    expectedDraftRevision: 0,
    unifiedDiff: [`--- a/${path}`, `+++ b/${path}`, '@@ -0,0 +1,1 @@', '+inserted', '@@ -2,1 +1,0 @@', '-removed'].join(
      '\n',
    ),
  });
  assert.equal(shifted.disposition, 'rejected');
  assert.equal(shifted.diagnostics[0]!.ruleId, 'diff-context-mismatch');
  assert.match(shifted.diagnostics[0]!.message, /Hunk 2.*require new start 2/);

  const unknown = workspace.applyUnifiedDiff({
    patchId: 'unknown',
    expectedDraftRevision: 0,
    unifiedDiff: titleDiff(workspace, 'After').replaceAll(path, 'graphs/unknown.yaml'),
  });
  assert.equal(unknown.disposition, 'rejected');
  assert.match(unknown.diagnostics[0]!.message, /unknown virtual graph document/iu);

  const traversal = workspace.applyUnifiedDiff({
    patchId: 'traversal',
    expectedDraftRevision: 0,
    unifiedDiff: titleDiff(workspace, 'After').replaceAll(path, '../active.yaml'),
  });
  assert.equal(traversal.disposition, 'rejected');
  assert.match(traversal.diagnostics[0]!.message, /normalized relative .*path/iu);

  const timestamped = workspace.applyUnifiedDiff({
    patchId: 'timestamped',
    expectedDraftRevision: 0,
    unifiedDiff: titleDiff(workspace, 'After').replaceAll(path, `${path}\t2026-07-26`),
  });
  assert.equal(timestamped.disposition, 'rejected');
  assert.equal(timestamped.diagnostics[0]!.ruleId, 'invalid-unified-diff');
  assert.match(timestamped.diagnostics[0]!.message, /normalized relative virtual-document path/iu);

  const unknownReplacement = workspace.replaceDocument({
    patchId: 'unknown-replacement',
    expectedDraftRevision: 0,
    path: 'graphs/unknown.yaml',
    contents: original.contents,
  });
  assert.equal(unknownReplacement.disposition, 'rejected');
  assert.match(unknownReplacement.diagnostics[0]!.message, /unknown virtual graph document/iu);

  const traversalReplacement = workspace.replaceDocument({
    patchId: 'traversal-replacement',
    expectedDraftRevision: 0,
    path: '../active.yaml',
    contents: original.contents,
  });
  assert.equal(traversalReplacement.disposition, 'rejected');
  assert.match(traversalReplacement.diagnostics[0]!.message, /normalized relative path/iu);

  const invalidYamlDiff = oneLineReplacementDiff({
    contents: original.contents,
    path,
    select: (line) => line.includes('title: Before'),
    replace: (line) => line.replace('title: Before', 'title: ['),
  });
  const invalidYaml = workspace.applyUnifiedDiff({
    patchId: 'invalid-yaml',
    expectedDraftRevision: 0,
    unifiedDiff: invalidYamlDiff,
  });
  assert.equal(invalidYaml.disposition, 'rejected');
  assert.match(invalidYaml.diagnostics[0]!.message, /not valid YAML/iu);

  assert.equal(workspace.getDraftRevision(), 0);
  assert.equal(workspace.hasDraftChanges(), false);
  assert.equal(workspace.readDocument(path).contents, original.contents);
  assert.throws(
    () => workspace.readDocument('../active.yaml'),
    (error: unknown) => error instanceof VirtualGraphWorkspaceError && error.code === 'invalid-document-path',
  );
});

test('host secret placeholders cannot be changed and safe empty secret-like fields cannot acquire raw values', () => {
  const workspace = createVirtualGraphWorkspace({ project: project() });
  const path = getVirtualGraphDocumentPath(activeGraphId);
  const document = workspace.readDocument(path);
  const tamperedPlaceholderDiff = oneLineReplacementDiff({
    contents: document.contents,
    path,
    select: (line) => line.includes('$graphBuilderSecret:'),
    replace: (line) => line.replace(/host-secret:[^ ]+$/u, 'host-secret:tampered'),
  });
  const tampered = workspace.applyUnifiedDiff({
    patchId: 'tampered-secret',
    expectedDraftRevision: 0,
    unifiedDiff: tamperedPlaceholderDiff,
  });
  assert.equal(tampered.disposition, 'rejected');
  assert.match(tampered.diagnostics[0]!.message, /changed the host-owned secret placeholder/iu);

  const tamperedReplacement = workspace.replaceDocument({
    patchId: 'tampered-secret-replacement',
    expectedDraftRevision: 0,
    path,
    contents: document.contents.replace(/host-secret:[^ \n]+/u, 'host-secret:tampered'),
  });
  assert.equal(tamperedReplacement.disposition, 'rejected');
  assert.match(tamperedReplacement.diagnostics[0]!.message, /changed the host-owned secret placeholder/iu);

  const rawPasswordDiff = oneLineReplacementDiff({
    contents: document.contents,
    path,
    select: (line) => line.includes('password: ""'),
    replace: (line) => line.replace('password: ""', 'password: leaked'),
  });
  const rawPassword = workspace.applyUnifiedDiff({
    patchId: 'raw-password',
    expectedDraftRevision: 0,
    unifiedDiff: rawPasswordDiff,
  });
  assert.equal(rawPassword.disposition, 'rejected');
  assert.match(rawPassword.diagnostics[0]!.message, /introduced a new secret-like field/iu);
  assert.equal(workspace.getDraftRevision(), 0);
});

test('safe secret lookup policy fields remain editable while blocking validation remains atomic', () => {
  const blockingDiagnostic: GraphDiagnostic = {
    diagnosticKey: 'blocked-title',
    ruleId: 'blocked-title',
    rulesVersion: 'test-v1',
    severity: 'error',
    verification: 'verified',
    message: 'The candidate title is blocked.',
    graphId: activeGraphId,
  };
  const blocked = createVirtualGraphWorkspace({
    project: project(),
    validateCandidate: () => ({
      completeness: 'complete',
      diagnostics: [blockingDiagnostic],
      blockingDiagnosticKeys: [blockingDiagnostic.diagnosticKey],
    }),
  });
  const blockedPath = getVirtualGraphDocumentPath(activeGraphId);
  const rejected = blocked.replaceDocument({
    patchId: 'blocked',
    expectedDraftRevision: 0,
    path: blockedPath,
    contents: blocked.readDocument(blockedPath).contents.replace('title: Before', 'title: Blocked'),
  });
  assert.equal(rejected.disposition, 'rejected');
  assert.equal(rejected.attemptedDelta?.graphDeltas[0]?.graphId, activeGraphId);
  assert.equal(blocked.getDraft().graphs[activeGraphId]!.nodes[0]!.title, 'Before');
  assert.equal(blocked.getDraftRevision(), 0);

  const editable = createVirtualGraphWorkspace({ project: project() });
  const path = getVirtualGraphDocumentPath(activeGraphId);
  const sourceDiff = oneLineReplacementDiff({
    contents: editable.readDocument(path).contents,
    path,
    select: (line) => line.includes('apiKeySource: environment'),
    replace: (line) => line.replace('environment', 'programmatic'),
  });
  const applied = editable.applyUnifiedDiff({
    patchId: 'safe-source',
    expectedDraftRevision: 0,
    unifiedDiff: sourceDiff,
  });
  assert.equal(applied.disposition, 'applied');
  assert.equal(
    (editable.getDraft().graphs[activeGraphId]!.nodes[0]!.data as Record<string, unknown>).apiKeySource,
    'programmatic',
  );
});

test('internal documents may exceed the provider envelope while cursor reads remain complete and bounded', () => {
  const longText = `prefix-${'🙂'.repeat(150 * 1024)}-suffix`;
  const workspace = createVirtualGraphWorkspace({
    project: project({ text: longText }),
  });
  const path = getVirtualGraphDocumentPath(activeGraphId);
  const read = workspace.readDocument(path, 1, 2_000);
  const context = workspace.getPolicyWorkspaceContext(activeGraphId);

  assert.ok(read.totalLineCount > 0);
  assert.ok(Buffer.byteLength(read.contents, 'utf8') <= 12 * 1024);
  assert.equal(read.truncated, true);
  assert.equal(context.activeDocument.content, '');
  assert.equal(context.activeDocument.nextOffset, 0);
  assert.equal(context.activeDocument.truncated, true);
  assert.ok(context.activeDocument.totalLines >= context.activeDocument.endLine);

  const chunks: string[] = [];
  let nextOffset: number | undefined;
  let expectedStartOffset = 0;
  do {
    const chunk = workspace.readDocument(path, 1, undefined, nextOffset);
    assert.equal(chunk.startOffset, expectedStartOffset);
    assert.ok(Buffer.byteLength(chunk.contents, 'utf8') <= 12 * 1024);
    assert.equal(chunk.contents.length, chunk.endOffset - chunk.startOffset);
    chunks.push(chunk.contents);
    expectedStartOffset = chunk.endOffset;
    nextOffset = chunk.nextOffset;
  } while (nextOffset !== undefined);

  const reconstructed = chunks.join('');
  assert.equal(reconstructed.length, context.activeDocument.totalLength);
  assert.ok(reconstructed.includes(`${'🙂'.repeat(8)}-suffix\n`));
});

test('full replacement accepts documents above the provider envelope and rejects documents above the internal cap', () => {
  const workspace = createVirtualGraphWorkspace({ project: project() });
  const path = getVirtualGraphDocumentPath(activeGraphId);
  const original = workspace.readDocument(path).contents;
  const largeText = 'x'.repeat(300 * 1024);
  const largeContents = original.replace('text: keep', `text: ${largeText}`);
  assert.ok(Buffer.byteLength(largeContents, 'utf8') > 256 * 1024);

  const applied = workspace.replaceDocument({
    patchId: 'large-replacement',
    expectedDraftRevision: 0,
    path,
    contents: largeContents,
  });
  assert.equal(applied.disposition, 'applied');
  assert.equal((workspace.getDraft().graphs[activeGraphId]!.nodes[0]!.data as Record<string, unknown>).text, largeText);
  assert.equal(workspace.getPolicyWorkspaceContext(activeGraphId).activeDocument.truncated, true);

  const oversizedContents = largeContents.replace(/text: [x]*/u, `text: ${'y'.repeat(4 * 1024 * 1024)}`);
  assert.ok(Buffer.byteLength(oversizedContents, 'utf8') > 4 * 1024 * 1024);
  const oversized = workspace.replaceDocument({
    patchId: 'oversized-replacement',
    expectedDraftRevision: 1,
    path,
    contents: oversizedContents,
  });
  assert.equal(oversized.disposition, 'rejected');
  assert.match(oversized.diagnostics[0]!.message, /no larger than 4194304 bytes/iu);
  assert.equal(workspace.getDraftRevision(), 1);
  assert.equal((workspace.getDraft().graphs[activeGraphId]!.nodes[0]!.data as Record<string, unknown>).text, largeText);
});

test('semantic-equivalent YAML edits are reported as no-ops without advancing revision', () => {
  const workspace = createVirtualGraphWorkspace({ project: project() });
  const path = getVirtualGraphDocumentPath(activeGraphId);
  const quotedTitleDiff = oneLineReplacementDiff({
    contents: workspace.readDocument(path).contents,
    path,
    select: (line) => line.includes('title: Before'),
    replace: (line) => line.replace('title: Before', 'title: "Before"'),
  });
  const result = workspace.applyUnifiedDiff({
    patchId: 'quoted-title',
    expectedDraftRevision: 0,
    unifiedDiff: quotedTitleDiff,
  });

  assert.equal(result.disposition, 'no-op');
  assert.deepEqual(result.delta, { graphDeltas: [] });
  assert.equal(workspace.getDraftRevision(), 0);
  assert.equal(workspace.hasDraftChanges(), false);
});

test('helper batches are authorized, replayable, atomic and confined to host-created documents', () => {
  const base = project();
  base.graphs[activeGraphId]!.metadata!.name = 'Reports/Main';
  const create = { type: 'create-graphs', baseRevision: 0, names: ['Totals', '顧客'] } as const;
  const change = { ...create, names: [...create.names] };
  const workspace = (scope: Parameters<typeof captureGraphBuilderEditScope>[2]) =>
    createVirtualGraphWorkspace({
      project: base,
      scope: captureGraphBuilderEditScope(base, activeGraphId, scope),
    });
  for (const locked of [workspace(undefined), workspace({ kind: 'selected-nodes', nodeIds: ['node-1' as NodeId] })]) {
    assert.equal(locked.editHelpers('denied', change).disposition, 'rejected');
    assert.deepEqual(locked.getDraft(), base);
  }
  const existing = Array.from({ length: 30 }, (_, i) => ('existing-' + i) as GraphId);
  for (const id of existing) base.graphs[id] = { metadata: { id, name: id }, nodes: [], connections: [] };
  const limited = workspace({ kind: 'additional-graphs', graphIds: existing, allowCreateGraphs: true });
  assert.equal(limited.getPolicyWorkspaceContext(activeGraphId).helperSlots, 1);
  assert.equal(limited.editHelpers('overflow', change).disposition, 'rejected');
  assert.equal(limited.editHelpers('fits', { ...change, names: ['Totals'] }).disposition, 'applied');
  assert.equal(limited.getPolicyWorkspaceContext(activeGraphId).helperSlots, 0);
  const ws = workspace({ kind: 'current-graph', allowCreateGraphs: true });
  for (const name of ['main', ' TOTALS ', '../parent', 'folder/child']) {
    assert.equal(
      ws.editHelpers('invalid-' + name.trim(), { ...change, names: ['Totals', name] }).disposition,
      'rejected',
    );
    assert.equal(ws.getDraftRevision(), 0);
    assert.deepEqual(ws.getDraft(), base);
  }
  assert.equal(ws.editHelpers('create', change).disposition, 'applied');
  const draft = ws.getDraft();
  const [one, two] = ws.helperIds();
  assert.ok(one && two && one !== two);
  assert.equal(draft.graphs[two]!.metadata?.name, 'Reports/顧客');
  assert.equal(ws.getProjectDraftDelta().graphDeltas.length, 2);
  assert.equal(ws.editHelpers('create', change).disposition, 'replayed');
  assert.deepEqual(ws.getDraft(), draft);
  assert.throws(() => ws.editHelpers('create', { ...change, names: ['different'] }), /different content/);
  assert.equal(ws.editHelpers('stale', { ...change, names: ['extra'] }).disposition, 'rejected');
  const discard = { type: 'discard-created-graphs', baseRevision: 1, graphIds: [one, two] } as const;
  assert.equal(ws.editHelpers('protected', { ...discard, graphIds: [one, activeGraphId] }).disposition, 'rejected');
  const path = getVirtualGraphDocumentPath(one);
  assert.equal(ws.readDocument(path).graphId, one);
  draft.graphs[one]!.metadata!.name = 'Unauthorized rename';
  assert.equal(ws.permits(draft), false);
  assert.equal(ws.editHelpers('discard', { ...discard, graphIds: [one, two] }).disposition, 'applied');
  assert.throws(() => ws.readDocument(path), /Unknown virtual/);
  assert.deepEqual(ws.getDraft(), base);
  assert.deepEqual(ws.getProjectDraftDelta().graphDeltas, []);
  assert.equal(ws.getDraftRevision(), 2);
});

function editingWorkspace(
  base: GraphBuilderAuthoringProject,
  grant?: Parameters<typeof captureGraphBuilderEditScope>[2],
) {
  const registry = createBuiltInRegistry();
  const catalog = createGraphBuilderAuthoringCatalog({ registry, project: base, referencedProjects: {} });
  const semantics = createAppGraphBuilderAuthoringSemantics({ registry, catalog, referencedProjects: {} });
  return createVirtualGraphWorkspace({
    project: base,
    scope: captureGraphBuilderEditScope(base, activeGraphId, grant),
    normalizeCandidate: ({ current, base: layoutBase, candidate, changedGraphIds, composition }) =>
      semantics.normalizeCandidate({
        base: current,
        original: base,
        layoutBase,
        project: candidate,
        changedGraphIds,
        composition,
      }),
    validateCandidate: (input) => semantics.validateCandidate({ ...input, allowExistingIssues: true }),
  });
}

test('renaming uses the same final title bounds for composition and YAML, and describes cosmetic edits', () => {
  const ws = editingWorkspace(project());
  const path = getVirtualGraphDocumentPath(activeGraphId);
  const contents = ws.readDocument(path).contents;
  for (const [i, title] of ['', '    ', 'x'.repeat(257)].entries()) {
    const update = ws.compose('title-' + i, {
      type: 'compose',
      baseRevision: 0,
      graphs: [{ target: 'active', nodes: [], connections: [], updates: [{ id: 'node-1', title }] }],
    });
    const yaml = ws.replaceDocument({
      patchId: 'yaml-' + i,
      path,
      expectedDraftRevision: 0,
      contents: contents.replace('title: Before', 'title: ' + JSON.stringify(title)),
    });
    for (const result of [update, yaml]) {
      assert.equal(result.disposition, 'rejected');
      assert.match(result.diagnostics[0]!.message, /title.*256/);
    }
  }
  assert.equal(ws.getDraftRevision(), 0);
  const rename = ws.compose('rename', {
    type: 'compose',
    baseRevision: 0,
    graphs: [{ target: 'active', nodes: [], connections: [], updates: [{ id: 'node-1', title: 'User specified' }] }],
  });
  assert.equal(rename.disposition, 'applied');
  assert.equal(ws.getDraft().graphs[activeGraphId]!.nodes[0]!.title, 'User specified');
  assert.match(ws.getEditNotice([activeGraphId]), /Only node titles/);
});

test('a targeted correction retains other edits without echoing the submitted value', () => {
  const ws = editingWorkspace(project());
  const result = ws.compose('wrong-setting', {
    type: 'compose',
    baseRevision: 0,
    graphs: [
      {
        target: 'active',
        nodes: [],
        connections: [],
        updates: [{ id: 'node-1', title: 'Custom name', settings: { text: ['do-not-repeat'] } }],
      },
    ],
  });
  assert.equal(result.disposition, 'rejected');
  assert.match(result.diagnostics[0]!.message, /node node-1.*text.*string.*settingIndex 0/);
  assert.doesNotMatch(JSON.stringify(result), /do-not-repeat/);
  const corrected = ws.compose('fix', {
    type: 'repair-compose',
    patchId: 'wrong-setting',
    baseRevision: 0,
    target: 'active',
    replacement: { nodeId: 'node-1', settingIndex: 0, value: 'Hello' },
  });
  assert.equal(corrected.disposition, 'applied');
  const node = ws.getDraft().graphs[activeGraphId]!.nodes[0]!;
  assert.equal(node.title, 'Custom name');
  assert.equal((node.data as { text: string }).text, 'Hello');
  assert.match(ws.getEditNotice([activeGraphId]), /1 existing node was renamed/);
});

test('dropping the only invalid setting keeps sibling edits and allows another targeted repair', () => {
  const ws = editingWorkspace(project());
  const rejected = ws.compose('batch', {
    type: 'compose',
    baseRevision: 0,
    graphs: [
      {
        target: 'active',
        updates: [{ id: 'node-1', settings: { unknownSetting: true } }],
        nodes: [
          {
            id: 'note',
            type: 'text',
            title: 'Text - text - greeting',
            settings: { text: 'Hello', normalizeLineEndings: 5 },
          },
        ],
        connections: [],
      },
    ],
  });
  assert.equal(rejected.disposition, 'rejected');
  assert.match(rejected.diagnostics[0]!.message, /node-1.*unknownSetting.*settingIndex 0/);
  const repair = { type: 'repair-compose', baseRevision: 0, target: 'active' } as const;
  const second = ws.compose('drop', {
    ...repair,
    patchId: 'batch',
    replacement: { nodeId: 'node-1', settingIndex: 0 },
  });
  assert.equal(second.disposition, 'rejected');
  assert.match(second.diagnostics[0]!.message, /note.*boolean.*settingIndex 1/);
  assert.equal(ws.getDraftRevision(), 0);
  const missed = ws.compose('miss', {
    ...repair,
    patchId: 'drop',
    replacement: { nodeId: 'note', settingIndex: 2, value: false },
  });
  assert.equal(missed.disposition, 'rejected');
  assert.match(missed.diagnostics[0]!.message, /settingIndex/);
  assert.deepEqual(ws.getDraft(), project());
  const fixed = ws.compose('fix', {
    ...repair,
    patchId: 'miss',
    replacement: { nodeId: 'note', settingIndex: 1, value: false },
  });
  assert.equal(fixed.disposition, 'applied');
  const [original, note] = ws.getDraft().graphs[activeGraphId]!.nodes;
  assert.deepEqual(original, project().graphs[activeGraphId]!.nodes[0]);
  assert.equal(note!.title, 'Text - greeting');
  assert.equal((note!.data as { text: string }).text, 'Hello');
});

test('composition retries preserve host identities, scope, secrets and untouched records', () => {
  const base = project();
  const graph = {
    target: 'active',
    nodes: [{ id: 'added', type: 'text', settings: { text: 'hello' } }],
    connections: [],
  };
  const proposal = {
    type: 'compose' as const,
    baseRevision: 0,
    graphs: [graph, { ...graph, target: 'new:a', name: 'Helper' }],
  };
  const selected = editingWorkspace(base, { kind: 'selected-nodes', nodeIds: ['node-1' as NodeId] });
  assert.equal(selected.compose('only-selected', { ...proposal, graphs: [graph] }).disposition, 'rejected');
  assert.equal(editingWorkspace(base).compose('unauthorized', proposal).disposition, 'rejected');
  const ws = editingWorkspace(base, { kind: 'current-graph', allowCreateGraphs: true });
  const protectedField = ws.compose('secret', {
    ...proposal,
    graphs: [{ ...graph, nodes: [{ id: 'token', type: 'text', settings: { password: 'never-export' } }] }],
  });
  assert.equal(protectedField.disposition, 'rejected');
  assert.doesNotMatch(JSON.stringify(protectedField), /never-export/);
  assert.deepEqual(ws.getDraft(), base);
  const applied = ws.compose('create', proposal);
  assert.equal(applied.disposition, 'applied');
  const draft = ws.getDraft();
  assert.deepEqual(draft.graphs[activeGraphId]!.nodes[0], base.graphs[activeGraphId]!.nodes[0]);
  assert.equal(ws.helperIds().length, 1);
  assert.equal(ws.compose('create', proposal).disposition, 'replayed');
  assert.equal(ws.compose('stale', proposal).disposition, 'rejected');
  assert.equal(
    ws.compose('expired', {
      type: 'repair-compose',
      baseRevision: 1,
      patchId: 'create',
      target: 'active',
      replacement: { id: 'added', type: 'text' },
    }).disposition,
    'rejected',
  );
  const helper = ws.helperIds()[0]!;
  const path = getVirtualGraphDocumentPath(helper);
  ws.checkpoint();
  const moved = ws.replaceDocument({
    patchId: 'move-reviewed-card',
    path,
    expectedDraftRevision: 1,
    contents: ws.readDocument(path).contents.replace(/\bx: -?\d+/, 'x: 12345'),
  });
  assert.equal(moved.disposition, 'rejected');
  assert.match(moved.diagnostics[0]!.message, /repositioning/);
  assert.equal(ws.getDraftRevision(), 1);
  assert.deepEqual(ws.getDraft(), draft);
});

test('one invalid record rejects the whole edit, including reserved helpers and earlier valid changes', () => {
  const base = project();
  const g = base.graphs[activeGraphId]!;
  g.nodes.push({
    id: 'next' as NodeId,
    title: 'Next',
    type: 'text',
    data: { text: '{{name}}' },
    visualData: { x: 600, y: 0 },
  });
  g.connections.push({
    outputNodeId: g.nodes[0]!.id,
    outputId: 'output' as PortId,
    inputNodeId: 'next' as NodeId,
    inputId: 'name' as PortId,
  });
  const ws = editingWorkspace(base, { kind: 'current-graph', allowCreateGraphs: true });
  const wire: [string, string, string, string] = ['node-1', 'output', 'next', 'name'];
  const update = { id: 'node-1', settings: { text: 'Changed' } };
  const invalid: Partial<ComposeDecision['graphs'][number]>[] = [
    { updates: [update, update] },
    { updates: [update, { id: 'next', settings: { txet: 'typo' } }] },
    { updates: [update, { id: 'next', settings: { text: null } }] },
    { removeNodes: ['missing'] },
    { removeNodes: ['next'] },
    { removeNodes: ['next', 'next'], removeConnections: [wire] },
    { removeNodes: ['node-1'], removeConnections: [wire] },
    { removeNodes: ['next'], removeConnections: [wire], nodes: [{ id: 'next', type: 'number' }] },
    { removeConnections: [wire, wire] },
    { removeConnections: [['node-1', 'stale', 'next', 'name']] },
    { removeConnections: [wire], connections: [wire] },
    { nodes: [{ id: 'other', type: 'text' }], connections: [['other', 'output', 'next', 'name']] },
    { removeConnections: [wire], connections: [['node-1', 0, 'next', 'name']] },
  ];
  for (const [i, change] of invalid.entries()) {
    const result = ws.compose('invalid-' + i, {
      type: 'compose',
      baseRevision: 0,
      graphs: [
        { target: 'new:valid', name: 'Helper', nodes: [{ id: 'one', type: 'number' }], connections: [] },
        { target: 'active', nodes: [], connections: [], updates: [update], ...change },
      ],
    });
    assert.equal(result.disposition, 'rejected', JSON.stringify(change));
    assert.equal(ws.getDraftRevision(), 0);
    assert.deepEqual(ws.helperIds(), []);
  }
  assert.deepEqual(ws.getDraft(), base);
  const selected = editingWorkspace(base, { kind: 'selected-nodes', nodeIds: [g.nodes[0]!.id] });
  const edit = { target: 'active', nodes: [], connections: [], updates: [update] };
  const crossing = selected.compose('crossing', {
    type: 'compose',
    baseRevision: 0,
    graphs: [{ ...edit, removeConnections: [wire] }],
  });
  assert.equal(crossing.diagnostics[0]?.ruleId, 'outside-edit-scope');
  const applied = selected.compose('one-setting', { type: 'compose', baseRevision: 0, graphs: [edit] });
  assert.equal(applied.disposition, 'applied');
  const expected = structuredClone(base);
  Object.assign(expected.graphs[activeGraphId]!.nodes[0]!.data as object, update.settings);
  assert.deepEqual(selected.getDraft(), expected);
});

test('restructuring preserves outside ports across composition, YAML, refinements and Apply', () => {
  const base = project();
  const g = base.graphs[activeGraphId]!;
  const text = (id: string) => ({
    id: id as NodeId,
    title: id,
    type: 'text',
    data: { text: '{{name}} {{other}}' },
    visualData: { x: 500, y: 0 },
  });
  g.nodes.push(text('format'), text('sink'), text('outside'));
  const wire = (from: string, to: string, input = 'name') => ({
    outputNodeId: from as NodeId,
    outputId: 'output' as PortId,
    inputNodeId: to as NodeId,
    inputId: input as PortId,
  });
  g.connections.push(wire('node-1', 'format'), wire('format', 'sink'));
  const grant = { kind: 'selected-nodes', nodeIds: ['format' as NodeId], allowRestructuring: true } as const;
  const ws = editingWorkspace(base, grant);
  const context = () => ws.getPolicyWorkspaceContext(activeGraphId);
  assert.equal(context().allowRestructuring, true);
  assert.equal(context().helperSlots, undefined);
  type Spec = ComposeDecision['graphs'][number];
  const apply = (id: string, spec: Partial<Spec>) =>
    ws.compose(id, {
      type: 'compose',
      baseRevision: ws.getDraftRevision(),
      graphs: [{ target: 'active', nodes: [], connections: [], ...spec }],
    });
  const addition = { id: 'extra', type: 'text', settings: { text: 'Hello {{name}}' } };
  const insert: Partial<Spec> = {
    nodes: [addition],
    removeConnections: [['format', 'output', 'sink', 'name']],
    connections: [
      ['format', 'output', 'extra', 'name'],
      ['extra', 'output', 'sink', 'name'],
    ],
  };
  const invalid: Partial<Spec>[] = [
    { nodes: [addition] },
    {
      ...insert,
      connections: [
        ['format', 'output', 'extra', 'name'],
        ['extra', 'output', 'sink', 'other'],
      ],
    },
    {
      ...insert,
      connections: [
        ['format', 'output', 'extra', 'name'],
        ['extra', 'output', 'outside', 'name'],
      ],
    },
    { connections: [['format', 'output', 'sink', 'other']] },
    { removeConnections: insert.removeConnections },
    {
      nodes: [{ id: 'public', type: 'graphOutput', settings: { id: 'new', dataType: 'string' } }],
      connections: [['format', 'output', 'public', 'value']],
    },
    { updates: [{ id: 'outside', title: 'forbidden' }] },
  ];
  for (const [index, spec] of invalid.entries()) {
    const result = apply('invalid-' + index, { updates: [{ id: 'format', title: 'also rolled back' }], ...spec });
    assert.equal(result.diagnostics[0]?.ruleId, 'outside-edit-scope', JSON.stringify(result));
    assert.equal(ws.getDraftRevision(), 0);
    assert.deepEqual(ws.getDraft(), base);
  }
  assert.equal(apply('insert', insert).disposition, 'applied');
  assert.equal(context().overview.selectedNodeCount, 2);
  const draft = ws.getDraft();
  assert.equal(ws.permits(draft), true);
  assert.equal(apply('detach', { removeConnections: [['format', 'output', 'extra', 'name']] }).disposition, 'rejected');
  const path = context().activeDocumentPath;
  const doc = YAML.parse(ws.readDocument(path).contents);
  doc.graph.connections = [wire('node-1', 'extra'), wire('extra', 'outside')];
  doc.graph.nodes = doc.graph.nodes.filter((n: { id: string }) => n.id !== 'format');
  const replace = (patchId: string) =>
    ws.replaceDocument({ path, patchId, expectedDraftRevision: 1, contents: YAML.stringify(doc) });
  assert.equal(replace('redirect').diagnostics[0]?.ruleId, 'outside-edit-scope');
  assert.deepEqual(ws.getDraft(), draft);
  doc.graph.connections[1] = wire('extra', 'sink');
  assert.equal(replace('replacement').disposition, 'applied');
  assert.equal(context().overview.selectedNodeCount, 1);
  assert.equal(apply('refine', { updates: [{ id: 'extra', title: 'New format' }] }).disposition, 'applied');
  const final = ws.getDraft();
  assert.equal(ws.permits(final), true);
  final.graphs[activeGraphId]!.connections[1]!.inputId = 'other' as PortId;
  assert.equal(ws.permits(final), false);
});

test('fan-out requires a unique one-for-one crossing and explicit inside port changes', () => {
  const base = project();
  const g = base.graphs[activeGraphId]!;
  const inside = 'inside' as NodeId;
  g.nodes.push({
    id: inside,
    type: 'text',
    title: 'Inside',
    data: { text: '{{a}}{{b}}{{c}}{{d}}' },
    visualData: { x: 0, y: 0 },
  });
  const inbound = (input: string) => ({
    outputNodeId: g.nodes[0]!.id,
    outputId: 'output' as PortId,
    inputNodeId: inside,
    inputId: input as PortId,
  });
  g.connections = [inbound('a'), inbound('b')];
  const scope = captureGraphBuilderEditScope(base, activeGraphId, {
    kind: 'selected-nodes',
    nodeIds: [inside],
    allowRestructuring: true,
  });
  const draft = structuredClone(base);
  const next = draft.graphs[activeGraphId]!;
  next.connections = [inbound('a'), inbound('c')];
  assert.equal(scope.permits(draft), true);
  assert.equal(scope.permits(draft, undefined, { current: g, submitted: g }), false);
  assert.equal(scope.permits(draft, undefined, { current: g, submitted: next }), true);
  next.connections = [inbound('d'), inbound('c')];
  assert.equal(scope.permits(draft), false);
});

test('retiring a protected owner is visible in review and reserves its ID across edit formats until rollback', () => {
  const base = project();
  const ws = editingWorkspace(base);
  const { restore } = ws.checkpoint();
  const graph = { target: 'active', nodes: [], connections: [] };
  const added = { id: 'fresh', type: 'text', settings: { text: 'Hello' } };
  const remove = ws.compose('replace', {
    type: 'compose',
    baseRevision: 0,
    graphs: [{ ...graph, nodes: [added], removeNodes: ['node-1'] }],
  });
  assert.equal(remove.disposition, 'applied');
  const review = ws.getReviewGraph(activeGraphId, 1)!;
  assert.equal(review.changes.find((c) => c.kind === 'removed')!.removesProtectedSettings, true);
  assert.doesNotMatch(JSON.stringify(review), /secret-value/);
  const reuse = ws.compose('reuse', {
    type: 'compose',
    baseRevision: 1,
    graphs: [{ ...graph, nodes: [{ ...added, id: 'node-1' }] }],
  });
  assert.equal(reuse.disposition, 'rejected');
  const path = getVirtualGraphDocumentPath(activeGraphId);
  const doc = ws.readDocument(path).contents;
  const yaml = ws.replaceDocument({
    patchId: 'yaml',
    path,
    expectedDraftRevision: 1,
    contents: doc.replace('id: fresh', 'id: node-1'),
  });
  assert.equal(yaml.disposition, 'rejected');
  assert.match(yaml.diagnostics[0]!.message, /fresh node ID/);
  restore();
  assert.deepEqual(ws.getDraft(), base);
  const changed = ws.compose('retry', {
    type: 'compose',
    baseRevision: 0,
    graphs: [{ ...graph, updates: [{ id: 'node-1', disabled: true, title: 'Paused' }] }],
  });
  assert.equal(changed.disposition, 'applied');
  assert.equal(ws.getDraft().graphs[activeGraphId]!.nodes[0]!.disabled, true);
});

test('adapter and normalizer changes cannot introduce, remove, move or replace protected values', () => {
  const base = project();
  for (const [i, change] of [
    { password: 'introduced-secret' },
    { apiKey: '' },
    { apiKey: '', password: 'super-secret-value' },
    { apiKey: 'changed-secret' },
  ].entries()) {
    const ws = createVirtualGraphWorkspace({
      project: base,
      scope: captureGraphBuilderEditScope(base, activeGraphId),
      normalizeCandidate: ({ candidate }) => {
        Object.assign(candidate.graphs[activeGraphId]!.nodes[0]!.data as object, change);
        return candidate;
      },
    });
    const proposal = ws.compose('compose-' + i, {
      type: 'compose',
      baseRevision: 0,
      graphs: [{ target: 'active', nodes: [], connections: [], updates: [{ id: 'node-1', title: 'Changed' }] }],
    });
    const patch = ws.applyUnifiedDiff({
      patchId: 'diff-' + i,
      expectedDraftRevision: 0,
      unifiedDiff: titleDiff(ws, 'Changed'),
    });
    for (const result of [proposal, patch]) {
      assert.equal(result.diagnostics[0]!.ruleId, 'secret-placeholder-mismatch');
      assert.doesNotMatch(JSON.stringify(result), /introduced-secret|changed-secret|secret-value/);
    }
    assert.deepEqual(ws.getDraft(), base);
  }
});

test('YAML edits validate changed settings in variants and regular nodes without discarding older data', () => {
  const base = project();
  const ws = editingWorkspace(base);
  const path = getVirtualGraphDocumentPath(activeGraphId);
  const source = ws.readDocument(path).contents;
  function replace(
    patchId: string,
    change: (node: {
      type: string;
      data: Record<string, unknown>;
      variants: [{ data: Record<string, unknown> }];
    }) => void,
  ) {
    const doc = YAML.parse(source);
    change(doc.graph.nodes[0]);
    return ws.replaceDocument({ patchId, expectedDraftRevision: 0, path, contents: YAML.stringify(doc) });
  }
  const typo = ws.applyUnifiedDiff({
    patchId: 'typo',
    expectedDraftRevision: 0,
    unifiedDiff: oneLineReplacementDiff({
      path,
      contents: source,
      select: (line) => line.includes('text: keep'),
      replace: (line) => line.replace('text: keep', 'txet: keep'),
    }),
  });
  assert.equal(typo.disposition, 'rejected');
  assert.equal(replace('envelope', (n) => Object.assign(n, { txet: 'ignored' })).disposition, 'rejected');
  assert.equal(replace('variant-key', (n) => (n.variants[0].data.txet = 'ignored')).disposition, 'rejected');
  assert.equal(replace('variant-type', (n) => (n.variants[0].data.text = 42)).disposition, 'rejected');
  assert.equal(replace('remove-opaque', (n) => delete n.data.programmaticName).disposition, 'rejected');
  assert.equal(replace('substitution', (n) => (n.type = 'comment')).disposition, 'rejected');
  assert.equal(replace('valid', (n) => (n.data.text = 'Changed')).disposition, 'applied');
  const expected = structuredClone(base);
  Object.assign(expected.graphs[activeGraphId]!.nodes[0]!.data as object, { text: 'Changed' });
  assert.deepEqual(ws.getDraft(), expected);
});
