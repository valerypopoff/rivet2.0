// Offline regression corpus. Reconstruct from topology with fresh IDs, never
// ask a provider or use the previous run's implementation as the oracle.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { createBuiltInRegistry, deserializeProject, serializeProject } from '@valerypopoff/rivet2-core';
import { createGraphBuilderAuthoringCatalog } from '../../../src/features/graphBuilder/authoringCatalog.ts';
import { createAppGraphBuilderAuthoringSemantics } from '../../../src/features/graphBuilder/authoringSemantics.ts';
import { layoutGraphBuilderCreatedNodes } from '../../../src/features/graphBuilder/deterministicGraphLayout.ts';
import { createGraphBuilderSessionRuntime } from '../../../src/features/graphBuilder/sessionRuntime.ts';
import { policyResult } from '../../../src/features/graphBuilder/policyRunnerTestFixture.ts';
import { checkExamples } from '../../../src/features/graphBuilder/exampleVerification.ts';
import { bracket, contract, fixtures } from './cases.mjs';

const read = (name) => readFileSync(new URL(name, import.meta.url), 'utf8');
const dir = new URL('../../../../../artifacts/graph-builder-evaluation/offline/', import.meta.url);
mkdirSync(dir, { recursive: true });
const registry = createBuiltInRegistry();
const typed = (values) =>
  Object.fromEntries(Object.entries(values).map(([key, value]) => [key, { type: typeof value, value }]));
function topology(project) {
  const byId = (a, b) => a.id.localeCompare(b.id);
  return Object.fromEntries(
    Object.values(project.graphs).map((g) => [
      g.metadata.name,
      {
        nodes: g.nodes
          .map(({ id, type, title, data }) => ({
            id,
            type,
            title,
            data:
              type === 'subGraph'
                ? { ...data, graphId: project.graphs[data.graphId].metadata.name }
                : JSON.parse(JSON.stringify(data)),
          }))
          .sort(byId),
        connections: g.connections
          .map((w) => JSON.stringify([w.outputNodeId, w.outputId, w.inputNodeId, w.inputId]))
          .sort(),
      },
    ]),
  );
}

// One intentionally design-specific control. Reversing the scores at BOTH
// sides hides a defect from Main, but an isolated helper test still catches it.
async function checkCompensatingFaults(saved) {
  const graphs = structuredClone(saved.graphs);
  const helper = Object.values(graphs).find((g) => g.metadata.id !== 'main');
  const swap = (id) => (id === 'scoreA' ? 'scoreB' : id === 'scoreB' ? 'scoreA' : id);
  const signal = new AbortController().signal;
  const sample = { score1: 4, score2: 2, score3: 1, score4: 0, out1: false, out2: false, out3: false, out4: false };
  const mainCase = { inputs: typed(sample), outputs: typed(bracket(sample)) };
  const helperCase = {
    inputs: typed({ scoreA: 4, scoreB: 0, seedA: 1, seedB: 4 }),
    outputs: typed({ winningScore: 4, winner: 1, tie: false }),
  };
  const main = () => checkExamples(graphs.main, [mainCase], signal, { graphs, requireFullTree: true });
  const isolated = () => checkExamples(helper, [helperCase], signal);
  assert.deepEqual(await isolated(), ['passed']);
  for (const w of graphs.main.connections) w.inputId = swap(w.inputId);
  assert.deepEqual(await main(), ['output-mismatch']);
  for (const w of helper.connections) w.outputNodeId = swap(w.outputNodeId);
  assert.deepEqual(await main(), ['passed']);
  assert.deepEqual(await isolated(), ['output-mismatch']);
}
const baseline = JSON.parse(read('baseline.json'));
const tasks = JSON.parse(read('tasks.json'));
const smoke = process.argv.includes('--smoke');
const runs = Object.keys(baseline.runs);
const byTask = Map.groupBy(runs, (run) => run.split('-')[0]);
assert.deepEqual(new Set(byTask.keys()), new Set(Object.keys(tasks)));
let total = 0;
for (const [problem, designs] of byTask) {
  const examples = fixtures(problem, { smoke }).map(({ x, expected }) => ({
    inputs: typed(x),
    outputs: typed(expected),
  }));
  assert.ok(examples.length, 'No cases for ' + problem);
  for (const run of designs) {
    await replay(run, problem, examples);
    total += examples.length;
  }
}
console.log('Offline cases passed', total, 'scripted calls', runs.length);

// Replay each complete composition with unchanged node IDs. Time only placement,
// port resolution and routing, excluding the controller and grading examples.
function checkLayout(project, run) {
  const options = { registry, referencedProjects: {} };
  const catalog = createGraphBuilderAuthoringCatalog({ ...options, project });
  const semantics = createAppGraphBuilderAuthoringSemantics({ ...options, catalog });
  for (const graph of Object.values(project.graphs)) {
    const empty = { ...graph, nodes: [], connections: [] };
    const times = [];
    for (let pass = 0; pass < 3; pass++) {
      const copy = structuredClone(graph);
      for (const wire of copy.connections) delete wire.bendPoint;
      for (const node of copy.nodes) Object.assign(node.visualData, { x: 0, y: 0 });
      const start = performance.now();
      layoutGraphBuilderCreatedNodes(empty, copy, semantics.graphPorts(project, graph.metadata.id));
      times.push(performance.now() - start);
      assert.deepEqual(copy, graph, run + ' must reproduce the same layout');
    }
    console.log('Layout', run, graph.metadata.name, times.sort((a, b) => a - b)[1].toFixed(2), 'ms');
  }
}

async function replay(run, problem, examples) {
  let calls = 0;
  const [source] = deserializeProject(read(run + '.rivet-project'));
  const graphs = Object.values(source.graphs).map((g) => ({
    ...(g.metadata.id === 'main' ? { target: 'active' } : { target: 'new:' + g.metadata.id, name: g.metadata.name }),
    nodes: g.nodes.map(({ type, id, title, data }) => {
      if (type !== 'subGraph') return { id, type, title, settings: JSON.parse(JSON.stringify(data)) };
      const { graphId, ...settings } = data;
      return { id, type, title, call: 'new:' + graphId, settings };
    }),
    connections: g.connections.map((w) => [w.outputNodeId, w.outputId, w.inputNodeId, w.inputId]),
  }));
  const project = {
    metadata: source.metadata,
    graphs: { main: { metadata: source.graphs.main.metadata, nodes: [], connections: [] } },
    plugins: [],
  };
  const runtime = createGraphBuilderSessionRuntime({
    authoringProject: project,
    registry,
    referencedProjects: {},
    base: { activeGraphId: 'main', projectId: source.metadata.id },
    editScope: { kind: 'current-graph', allowCreateGraphs: true },
    request: tasks[problem],
    verifyIdentity: () => ({ matches: true, currentFingerprint: 'offline' }),
    // Keep the editor budgets and withhold all grading examples until after reopening.
    executePolicy: async (turn) => {
      calls++;
      return policyResult(turn, { type: 'compose', baseRevision: 0, complete: true, graphs });
    },
    commit: () => assert.fail('Offline replay must never Apply'),
  });
  await runtime.controller.start();
  const state = runtime.controller.getState();
  assert.equal(state.status, 'ready-for-preview', run + ' ' + JSON.stringify(state).slice(0, 950));
  assert.equal(calls, 1, run + ' should need exactly one complete composition');
  assert.equal(state.preview.examples?.status, 'no-examples');
  const draft = runtime.getDraft();
  checkLayout(draft, run);
  const contents = serializeProject(draft);
  const [saved] = deserializeProject(contents);
  // The original designs supply the purpose. Check the full saved title independently.
  for (const graph of Object.values(source.graphs)) {
    for (const node of graph.nodes) node.title = registry.getDynamicDisplayName(node.type) + ' - ' + node.title;
  }
  assert.deepEqual(topology(saved), topology(source));
  if (run === 'bracket-1') await checkCompensatingFaults(saved);
  const outputs = saved.graphs.main.nodes.filter((n) => n.type === 'graphOutput');
  assert.deepEqual(Object.fromEntries(outputs.map((n) => [n.data.id, n.data.dataType])), contract[problem]);
  const result = await checkExamples(saved.graphs.main, examples, new AbortController().signal, {
    graphs: saved.graphs,
    requireFullTree: true,
  });
  assert.equal(result.length, examples.length, run + ' must return one result per case');
  const failure = result.findIndex((v) => v !== 'passed');
  assert.equal(failure, -1, run + ' ' + result[failure] + ' ' + JSON.stringify(examples[failure]));
  writeFileSync(new URL(run + '.rivet-project', dir), contents);
  console.log(run, result.length);
}
