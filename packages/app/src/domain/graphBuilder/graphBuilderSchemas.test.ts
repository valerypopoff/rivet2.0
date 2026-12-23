import assert from 'node:assert/strict';
import test from 'node:test';
import type { GraphId, NodeConnection, PortId } from '@valerypopoff/rivet2-core';
import { z } from 'zod';
import {
  GRAPH_BUILDER_PROTOCOL_VERSION,
  GRAPH_BUILDER_TRANSACTIONAL_READ_TYPES,
  calculateGraphBuilderDraftDelta,
  canonicalGraphBuilderAuthoringStringify,
  canonicalGraphBuilderStringify,
  compareGraphBuilderStrings,
  graphBuilderStringTupleKey,
  getGraphBuilderDecisionRepair,
  graphValidationResultSchema,
  hashCanonicalGraphBuilderValue,
  hashGraphBuilderString,
  parseGraphBuilderDecision,
  parseGraphBuilderDocumentPatchResult,
  parseGraphBuilderProjectDraftDelta,
  parseGraphBuilderSessionResult,
  parseGraphValidationResult,
  parsePortableJson,
  toBoundedGraphBuilderIdentifier,
} from './index.js';

test('portable JSON parsing creates a prototype-free clone and canonicalizes object keys', () => {
  const parsed = parsePortableJson({ z: [3, { b: true, a: null }], a: 'first' });

  assert.equal(Object.getPrototypeOf(parsed), null);
  assert.equal(canonicalGraphBuilderStringify(parsed), '{"a":"first","z":[3,{"a":null,"b":true}]}');
  assert.equal(hashCanonicalGraphBuilderValue({ b: 2, a: 1 }), hashCanonicalGraphBuilderValue({ a: 1, b: 2 }));
});

test('Graph Builder string ordering is locale-independent UTF-16 code-unit order', () => {
  assert.ok(compareGraphBuilderStrings('z', 'ä') < 0);
  assert.ok(compareGraphBuilderStrings('ä', 'z') > 0);
  assert.equal(compareGraphBuilderStrings('same', 'same'), 0);
});

test('Graph Builder tuple identities cannot collide through embedded delimiters', () => {
  assert.notEqual(graphBuilderStringTupleKey('a', 'b'), graphBuilderStringTupleKey('a\0b'));
  assert.notEqual(graphBuilderStringTupleKey('a\0b', 'c'), graphBuilderStringTupleKey('a', 'b\0c'));
});

test('bounded identifiers do not split a Unicode surrogate pair before the hash suffix', () => {
  const value = `${'a'.repeat(134)}😀${'b'.repeat(80)}`;
  const bounded = toBoundedGraphBuilderIdentifier(value);

  assert.ok(bounded.length <= 160);
  assert.doesNotMatch(bounded, /[\uD800-\uDFFF]/u);
  assert.match(bounded, /:fnv1a64:[0-9a-f]{16}$/);
});

test('string hashing preserves UTF-8 identities and distinguishes unpaired surrogates', () => {
  assert.equal(hashGraphBuilderString('abc'), 'fnv1a64:e71fa2190541574b');
  assert.notEqual(hashGraphBuilderString('\ud800'), hashGraphBuilderString('\ud801'));
  assert.notEqual(hashGraphBuilderString('\ud800'), hashGraphBuilderString('\ufffd'));
});

test('portable JSON parsing rejects dangerous keys, prototypes, cycles, and unsafe numbers', () => {
  const dangerous = JSON.parse('{"safe":true,"__proto__":{"polluted":true}}');
  assert.throws(() => parsePortableJson(dangerous), /Dangerous object key/);
  assert.throws(() => parsePortableJson(new Date()), /Only plain objects/);
  assert.throws(() => parsePortableJson(Number.POSITIVE_INFINITY), /finite and within the safe numeric range/);
  assert.throws(() => parsePortableJson(Number.MAX_SAFE_INTEGER + 1), /finite and within the safe numeric range/);

  const cyclic: Record<string, unknown> = {};
  cyclic.self = cyclic;
  assert.throws(() => parsePortableJson(cyclic), /Cyclic values/);
});

test('portable JSON parsing rejects non-data surfaces without invoking accessors', () => {
  const sparse = new Array<unknown>(2);
  sparse[1] = 'present';
  assert.throws(() => parsePortableJson(sparse), /Sparse arrays/);

  const extraArrayProperty = ['present'] as unknown[] & { extra?: string };
  extraArrayProperty.extra = 'hidden from JSON serialization';
  assert.throws(() => parsePortableJson(extraArrayProperty), /hidden or extra/);

  let getterCalls = 0;
  const accessor = {};
  Object.defineProperty(accessor, 'secret', {
    enumerable: true,
    get() {
      getterCalls += 1;
      return 'must-not-run';
    },
  });
  assert.throws(() => parsePortableJson(accessor), /data properties/);
  assert.equal(getterCalls, 0);

  const hidden = { visible: true };
  Object.defineProperty(hidden, 'hidden', { value: true });
  assert.throws(() => parsePortableJson(hidden), /non-enumerable/);

  const symbol = { visible: true, [Symbol('hidden')]: true };
  assert.throws(() => parsePortableJson(symbol), /Symbol-keyed/);
});

test('portable size and canonical serialization cannot be replaced by toJSON hooks', () => {
  let inheritedToJsonCalls = 0;
  Object.defineProperty(Object.prototype, 'toJSON', {
    configurable: true,
    value() {
      inheritedToJsonCalls += 1;
      return { hijacked: true };
    },
  });
  Object.defineProperty(Array.prototype, 'toJSON', {
    configurable: true,
    value() {
      inheritedToJsonCalls += 1;
      return ['hijacked'];
    },
  });
  try {
    assert.equal(canonicalGraphBuilderStringify({ z: [2, 1], a: true }), '{"a":true,"z":[2,1]}');
    assert.throws(() => parsePortableJson(['x'.repeat(100)], { maxBytes: 10 }), /10-byte limit/);
    assert.equal(inheritedToJsonCalls, 0);
  } finally {
    delete (Object.prototype as { toJSON?: unknown }).toJSON;
    delete (Array.prototype as { toJSON?: unknown }).toJSON;
  }

  let ownToJsonCalls = 0;
  const objectWithToJson = {
    safe: true,
    toJSON() {
      ownToJsonCalls += 1;
      return {};
    },
  };
  assert.throws(() => parsePortableJson(objectWithToJson), /Unsupported function value.*toJSON/);

  const arrayWithToJson = ['safe'];
  Object.defineProperty(arrayWithToJson, 'toJSON', {
    configurable: true,
    value() {
      ownToJsonCalls += 1;
      return [];
    },
  });
  assert.throws(() => parsePortableJson(arrayWithToJson), /hidden or extra properties/);

  const objectWithToJsonAccessor = { safe: true };
  Object.defineProperty(objectWithToJsonAccessor, 'toJSON', {
    configurable: true,
    enumerable: true,
    get() {
      ownToJsonCalls += 1;
      return () => ({});
    },
  });
  assert.throws(() => parsePortableJson(objectWithToJsonAccessor), /data properties/);
  assert.equal(ownToJsonCalls, 0);
});

test('authoring identity serialization is stable, omits optional object fields, and fails closed', () => {
  assert.equal(
    canonicalGraphBuilderAuthoringStringify({
      z: { present: true, omitted: undefined },
      a: [1, 2],
    }),
    '{"a":[1,2],"z":{"present":true}}',
  );

  const cyclic: Record<string, unknown> = {};
  cyclic.self = cyclic;
  assert.throws(() => canonicalGraphBuilderAuthoringStringify(cyclic), /authoring identity is cyclic/);

  const sparse = new Array<unknown>(2);
  sparse[1] = 'present';
  assert.throws(() => canonicalGraphBuilderAuthoringStringify(sparse), /sparse array data/);
  assert.throws(() => canonicalGraphBuilderAuthoringStringify([undefined]), /undefined array data/);
  assert.throws(() => canonicalGraphBuilderAuthoringStringify(new Date()), /non-plain object/);

  const hidden = { visible: true };
  Object.defineProperty(hidden, 'hidden', { value: true });
  assert.throws(() => canonicalGraphBuilderAuthoringStringify(hidden), /non-enumerable data/);

  let getterCalls = 0;
  const accessorArray = ['safe'];
  Object.defineProperty(accessorArray, 0, {
    enumerable: true,
    get() {
      getterCalls += 1;
      return 'must-not-run';
    },
  });
  assert.throws(() => canonicalGraphBuilderAuthoringStringify(accessorArray), /non-data array entry/);
  assert.equal(getterCalls, 0);

  const extraArrayProperty = ['safe'] as string[] & { extra?: string };
  extraArrayProperty.extra = 'ignored by JSON';
  assert.throws(() => canonicalGraphBuilderAuthoringStringify(extraArrayProperty), /extra array data/);
});

test('authoring canonicalization cannot be replaced by inherited toJSON hooks', () => {
  let toJsonCalls = 0;
  Object.defineProperty(Object.prototype, 'toJSON', {
    configurable: true,
    value() {
      toJsonCalls += 1;
      return { hijacked: true };
    },
  });
  Object.defineProperty(Array.prototype, 'toJSON', {
    configurable: true,
    value() {
      toJsonCalls += 1;
      return ['hijacked'];
    },
  });
  try {
    assert.equal(canonicalGraphBuilderAuthoringStringify({ z: [2, 1], a: true }), '{"a":true,"z":[2,1]}');
    assert.equal(toJsonCalls, 0);
  } finally {
    delete (Object.prototype as { toJSON?: unknown }).toJSON;
    delete (Array.prototype as { toJSON?: unknown }).toJSON;
  }
});

test('composition repair reports the nested setting location without echoing provider fields', () => {
  for (const [patch, pattern] of [
    [{ title: 42 }, /graphs\[0\].updates\[0\].title as string/],
    [{ unexpected: 'content' }, /unlisted fields from decision.graphs\[0\].updates\[0\]/],
  ] as const) {
    assert.throws(
      () =>
        parseGraphBuilderDecision({
          type: 'compose',
          baseRevision: 0,
          graphs: [{ target: 'active', nodes: [], connections: [], updates: [{ id: 'a', ...patch }] }],
        }),
      (error) => {
        const { message } = getGraphBuilderDecisionRepair(error);
        assert.match(message, pattern);
        assert.doesNotMatch(message, /unexpected|content|42|Split larger/);
        return true;
      },
    );
  }
});

test('request-context decisions reject duplicate canonical read requests', () => {
  assert.throws(
    () =>
      parseGraphBuilderDecision({
        type: 'request-context',
        requests: [
          { type: 'search-node-types', queries: ['text'], limit: 5 },
          { limit: 5, queries: ['text'], type: 'search-node-types' },
        ],
      }),
    z.ZodError,
  );
});

test('a mixed read batch round-trips all supported requests, including a zero cursor', () => {
  const requests = [
    { type: 'search-node-types', queries: ['text'], limit: 5 },
    { type: 'read-virtual-document', path: 'graphs/active.yaml', startOffset: 0 },
    { type: 'get-node-templates', authoringChoiceIds: ['registered:text'] },
    { type: 'get-diagnostics' },
    { type: 'list-project-resources', graphId: 'helper', kinds: ['caller'], limit: 5, cursor: 'page' },
    { type: 'inspect-nodes', graphId: 'main', nodeIds: ['condition'], upstream: 1, downstream: 6 },
  ];
  assert.deepEqual(requests.map((r) => r.type).sort(), Object.values(GRAPH_BUILDER_TRANSACTIONAL_READ_TYPES).sort());
  const decision = { type: 'request-context', requests };
  assert.deepEqual(parseGraphBuilderDecision(decision), decision);
});

test('document patch decisions require a base revision and one exact standard unified diff', () => {
  const unifiedDiff = [
    '--- a/active-graph.yaml',
    '+++ b/active-graph.yaml',
    '@@ -1,2 +1,2 @@',
    ' nodes:',
    '-  old: {}',
    '+  new: {}',
  ].join('\n');
  const parsed = parseGraphBuilderDecision({
    type: 'apply-patch',
    baseRevision: 3,
    unifiedDiff,
    summary: 'Replace the node declaration.',
  });
  assert.equal(parsed.type, 'apply-patch');

  assert.throws(
    () =>
      parseGraphBuilderDecision({
        type: 'propose-patch',
        proposal: {
          protocolVersion: GRAPH_BUILDER_PROTOCOL_VERSION,
          operations: [{ op: 'createNode', clientId: 'node', authoringChoiceId: 'registered:text' }],
        },
      }),
    z.ZodError,
  );

  for (const decision of [
    { type: 'apply-patch', baseRevision: -1, unifiedDiff },
    {
      type: 'apply-patch',
      baseRevision: 3,
      unifiedDiff: unifiedDiff.replace('@@ -1,2 +1,2 @@', '@@ -1,3 +1,2 @@'),
    },
    {
      type: 'apply-patch',
      baseRevision: 3,
      unifiedDiff: unifiedDiff.replace('+++ b/active-graph.yaml', '+++ b/other.yaml'),
    },
    { type: 'apply-patch', baseRevision: 3, unifiedDiff, afterApply: 'ready-for-preview' },
  ]) {
    assert.throws(() => parseGraphBuilderDecision(decision), z.ZodError);
  }
});

test('document patch decisions may carry a large diff without relaxing nested setting limits', () => {
  const largeLine = 'x'.repeat(20_000);
  const parsed = parseGraphBuilderDecision({
    type: 'apply-patch',
    baseRevision: 0,
    unifiedDiff: ['--- a/active-graph.yaml', '+++ b/active-graph.yaml', '@@ -0,0 +1 @@', `+${largeLine}`].join('\n'),
  });
  assert.equal(parsed.type, 'apply-patch');

  assert.throws(
    () =>
      parseGraphBuilderDecision({
        type: 'request-context',
        requests: [
          {
            type: 'get-node-templates',
            authoringChoiceIds: ['registered:text'],
            authoringSettings: { text: largeLine },
          },
        ],
      }),
    /String exceeds the 16384-character limit/,
  );
});

test('document replacement decisions require one bounded normalized virtual document', () => {
  const content = [
    'version: 1',
    'graph:',
    '  metadata:',
    '    id: active-graph',
    '    name: Active',
    '  nodes: []',
    '  connections: []',
    '',
  ].join('\n');
  const parsed = parseGraphBuilderDecision({
    type: 'replace-document',
    baseRevision: 4,
    path: 'graphs/active-graph.yaml',
    content,
    summary: 'Rebuild the active graph.',
  });
  assert.equal(parsed.type, 'replace-document');

  for (const decision of [
    { type: 'replace-document', baseRevision: -1, path: 'graphs/active-graph.yaml', content },
    { type: 'replace-document', baseRevision: 4, path: '../active-graph.yaml', content },
    { type: 'replace-document', baseRevision: 4, path: '/graphs/active-graph.yaml', content },
    { type: 'replace-document', baseRevision: 4, path: 'graphs\\active-graph.yaml', content },
    { type: 'replace-document', baseRevision: 4, path: 'graphs/active-graph.yaml', content: '' },
    {
      type: 'replace-document',
      baseRevision: 4,
      path: 'graphs/active-graph.yaml',
      content,
      extra: true,
    },
  ]) {
    assert.throws(() => parseGraphBuilderDecision(decision), z.ZodError);
  }
});

test('read requests reject duplicate IDs and out-of-bounds traces', () => {
  const requests = [
    { type: 'search-node-types', queries: ['text', 'text'], limit: 5 },
    { type: 'get-node-templates', authoringChoiceIds: ['registered:text', 'registered:text'] },
    { type: 'list-project-resources', kinds: ['graph', 'graph'], limit: 5 },
    { type: 'inspect-nodes', nodeIds: ['a', 'a'] },
    { type: 'inspect-nodes', nodeIds: ['a'], downstream: 7 },
    { type: 'inspect-nodes', nodeIds: Array.from({ length: 13 }, (_, i) => String(i)) },
  ];

  for (const request of requests) {
    assert.throws(() => parseGraphBuilderDecision({ type: 'request-context', requests: [request] }), z.ZodError);
  }
});

test('configured node templates require one choice and non-empty settings', () => {
  const type = 'get-node-templates';
  const accepted = parseGraphBuilderDecision({
    type: 'request-context',
    requests: [
      {
        type,
        authoringChoiceIds: ['registered:codeNew'],
        authoringSettings: { code: 'return 1;' },
      },
    ],
  });
  assert.equal(accepted.type, 'request-context');

  for (const request of [
    {
      type,
      authoringChoiceIds: ['registered:codeNew'],
      authoringSettings: {},
    },
    {
      type,
      authoringChoiceIds: ['registered:codeNew', 'registered:text'],
      authoringSettings: { code: 'return 1;' },
    },
  ]) {
    assert.throws(() => parseGraphBuilderDecision({ type: 'request-context', requests: [request] }), z.ZodError);
  }
});

test('virtual document reads use bounded normalized relative paths and line windows', () => {
  const parsed = parseGraphBuilderDecision({
    type: 'request-context',
    requests: [{ type: 'read-virtual-document', path: 'graphs/active-graph.yaml', startLine: 1, lineCount: 2_000 }],
  });
  assert.equal(parsed.type, 'request-context');

  for (const request of [
    { type: 'read-virtual-document', path: '../active-graph.yaml' },
    { type: 'read-virtual-document', path: '/active-graph.yaml' },
    { type: 'read-virtual-document', path: 'graphs\\active-graph.yaml' },
    { type: 'read-virtual-document', path: 'active-graph.yaml', lineCount: 0 },
    { type: 'read-virtual-document', path: 'active-graph.yaml', startLine: 1, extra: true },
  ]) {
    assert.throws(() => parseGraphBuilderDecision({ type: 'request-context', requests: [request] }), z.ZodError);
  }
});

test('validation results require every blocking key to identify a returned diagnostic', () => {
  assert.throws(
    () =>
      graphValidationResultSchema.parse({
        completeness: 'complete',
        diagnostics: [],
        blockingDiagnosticKeys: ['missing'],
      }),
    z.ZodError,
  );
});

test('validation identities stay bounded and duplicate diagnostic keys fail closed', () => {
  const sharedPrefix = 'diagnostic:'.repeat(20);
  const first = toBoundedGraphBuilderIdentifier(`${sharedPrefix}first`);
  const second = toBoundedGraphBuilderIdentifier(`${sharedPrefix}second`);
  assert.ok(first.length <= 160);
  assert.ok(second.length <= 160);
  assert.notEqual(first, second);

  const duplicate = {
    diagnosticKey: 'duplicate',
    ruleId: 'test-rule',
    rulesVersion: 'test-v1',
    severity: 'error' as const,
    verification: 'verified' as const,
    message: 'Duplicate',
  };
  assert.throws(
    () =>
      parseGraphValidationResult({
        completeness: 'complete',
        diagnostics: [duplicate, duplicate],
        blockingDiagnosticKeys: ['duplicate', 'duplicate'],
      }),
    z.ZodError,
  );
});

test('patch results preserve wire counts, unique graph IDs and revision correlation on replay', () => {
  const wire = { outputNodeId: 'a', outputId: 'out', inputNodeId: 'b', inputId: 'left' } as NodeConnection;
  const other = { ...wire, inputId: 'right' as PortId };
  const graphDelta = calculateGraphBuilderDraftDelta(
    'graph' as GraphId,
    { nodes: [], connections: [wire, wire] },
    { nodes: [], connections: [other, { ...wire, bendPoint: { x: 10, y: 20 } }] },
  );
  assert.deepEqual(graphDelta.removedConnections, [wire]);
  assert.deepEqual(graphDelta.addedConnections, [other]);
  const delta = { graphDeltas: [graphDelta] };
  assert.deepEqual(parseGraphBuilderProjectDraftDelta(delta), delta);
  assert.throws(() => parseGraphBuilderProjectDraftDelta({ graphDeltas: [graphDelta, graphDelta] }), z.ZodError);

  const applied = {
    disposition: 'applied',
    patchId: 'document-patch-1',
    baseRevision: 2,
    draftRevision: 3,
    delta,
    diagnostics: [],
  };
  assert.deepEqual(parseGraphBuilderDocumentPatchResult(applied), applied);
  assert.throws(() => parseGraphBuilderDocumentPatchResult({ ...applied, draftRevision: 4 }), z.ZodError);

  const original = {
    disposition: 'no-op' as const,
    patchId: 'document-patch-2',
    baseRevision: 3,
    draftRevision: 3,
    delta: { graphDeltas: [] },
    diagnostics: [],
  };
  const replay = {
    disposition: 'replayed',
    patchId: original.patchId,
    baseRevision: original.baseRevision,
    draftRevision: original.draftRevision,
    diagnostics: original.diagnostics,
    original,
  };
  assert.deepEqual(parseGraphBuilderDocumentPatchResult(replay), replay);
  assert.throws(() => parseGraphBuilderDocumentPatchResult({ ...replay, draftRevision: 4 }), z.ZodError);
});

test('session results are versioned, bounded, and strict', () => {
  const result = parseGraphBuilderSessionResult({
    status: 'committed',
    base: {
      projectId: 'project',
      activeGraphId: 'graph',
      editorRevision: 3,
      projectFingerprint: 'project-fingerprint',
      registryContractFingerprint: 'registry-fingerprint',
      referencedProjectsFingerprint: 'references-fingerprint',
      policyConfigFingerprint: 'policy-fingerprint',
      validationRulesVersion: 'rules-v1',
      protocolVersion: GRAPH_BUILDER_PROTOCOL_VERSION,
    },
    draftRevision: 2,
    summary: 'Created and connected two nodes.',
  });

  assert.equal(result.status, 'committed');
  assert.throws(
    () =>
      parseGraphBuilderSessionResult({
        status: 'canceled',
        extra: true,
      }),
    z.ZodError,
  );
});
