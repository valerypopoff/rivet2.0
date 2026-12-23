// Provider-free editing benchmark. This command never loads credentials,
// the provider runner, user files or the private holdout.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { createHash } from 'node:crypto';
import { createBuiltInRegistry, deserializeProject } from '@valerypopoff/rivet2-core';
import {
  checkedGraphBuilderEditingFixtures as suite,
  createGraphBuilderEvaluationAdapter,
  runGraphBuilderDevelopmentEvaluation,
  materializeGraphBuilderEvaluationFixture,
} from '../../src/features/graphBuilder/evaluation/index.ts';
import { captureEvaluationProject } from '../../src/features/graphBuilder/evaluation/checks.ts';
import { replayEditingPolicy } from '../../src/features/graphBuilder/evaluation/editingReplay.ts';
import {
  createVirtualGraphWorkspace,
  getVirtualGraphDocumentPath,
} from '../../src/features/graphBuilder/virtualGraphWorkspace.ts';
import { createGraphBuilderSessionRuntime } from '../../src/features/graphBuilder/sessionRuntime.ts';
import { policyResult } from '../../src/features/graphBuilder/policyRunnerTestFixture.ts';
import { GRAPH_BUILDER_POLICY_VERSION } from '../../src/features/graphBuilder/policyManifest.ts';
import { canonicalGraphBuilderAuthoringStringify } from '../../src/features/graphBuilder/graphBuilderDomain.ts';
import { editingSampleWriter } from './editingSamples.ts';

const { values } = parseArgs({ options: { samples: { type: 'string' }, baseline: { type: 'boolean' } } });
const registry = createBuiltInRegistry();
const root = new URL('../../../../', import.meta.url);
const corpus = [
  'examples/rpg/RPG.rivet-project',
  'packages/app/graphs/code-node-generator.rivet-project',
  'packages/app/src/assets/templates/ai_agent_template.rivet-project',
  'packages/app/src/assets/templates/mcp_ai_agent_template.rivet-project',
  'packages/app/src/assets/tutorials/documentation-tutorial.rivet-project',
  'rivet.rivet-project',
];
const designs = ['bracket', 'rights', 'voucher'].flatMap((name) =>
  [1, 2, 3].map((i) => 'packages/app/scripts/graph-builder/baseline/' + name + '-' + i + '.rivet-project'),
);

function titlePatch(workspace, id) {
  const path = getVirtualGraphDocumentPath(id);
  const { startLine } = workspace.nodeResources(id).at(-1);
  let part = workspace.readDocument(path, startLine, 2000);
  let contents = part.contents;
  while (part.nextOffset != null && !contents.includes('      title:')) {
    part = workspace.readDocument(path, undefined, undefined, part.nextOffset);
    contents += part.contents;
  }
  const lines = contents.split('\n');
  const offset = lines.findIndex((line) => line.startsWith('      title:'));
  assert.ok(offset >= 0 && !/[>|][+-]?$/.test(lines[offset]), 'Expected a single-line final title');
  const line = startLine + offset;
  return [
    '--- a/' + path,
    '+++ b/' + path,
    '@@ -' + line + ',1 +' + line + ',1 @@',
    '-' + lines[offset],
    '+      title: Edited node title',
  ].join('\n');
}

async function titles(paths) {
  const result = { total: 0, inline: 0, ready: 0, blocked: [] };
  const digest = createHash('sha256');
  for (const path of paths) {
    const text = readFileSync(new URL(path, root), 'utf8').replace(/\r\n?/g, '\n');
    digest.update(text);
    const [{ data, ...project }] = deserializeProject(text);
    const base = canonicalGraphBuilderAuthoringStringify(project);
    const workspace = createVirtualGraphWorkspace({ project });
    for (const [id, g] of Object.entries(project.graphs)) {
      if (!g.nodes.length) continue;
      result.total++;
      const unifiedDiff = titlePatch(workspace, id);
      let attempts = 0;
      const errors = [];
      const runtime = createGraphBuilderSessionRuntime({
        activeGraphId: id,
        authoringProject: structuredClone(project),
        registry,
        referencedProjects: {},
        base: { activeGraphId: id, projectId: project.metadata.id },
        request: 'Retitle the final node.',
        verifyIdentity: () => ({ matches: true, currentFingerprint: 'offline' }),
        commit: () => assert.fail('Corpus edits must stay private'),
        executePolicy: async (turn) => {
          if (++attempts === 1) {
            if (!turn.workspace.activeDocument.truncated) result.inline++;
            return policyResult(turn, { type: 'apply-patch', baseRevision: 0, unifiedDiff, complete: true });
          }
          errors.push(...turn.diagnostics.filter((d) => d.severity === 'error').map((d) => d.ruleId));
          return policyResult(turn, { type: 'no-change', summary: 'Stopped after the first rejected edit.' });
        },
      });
      await runtime.controller.start();
      const state = runtime.controller.getState();
      if (state.status === 'ready-for-preview') {
        const expected = structuredClone(project);
        expected.graphs[id].nodes.at(-1).title = 'Edited node title';
        assert.equal(
          canonicalGraphBuilderAuthoringStringify(runtime.getDraft()) ===
            canonicalGraphBuilderAuthoringStringify(expected),
          true,
          path + ' ' + id + ' changed more than a title',
        );
        result.ready++;
        await runtime.controller.discard();
      } else {
        assert.ok(errors.length, path + ' ' + g.metadata.name + ' ' + state.status);
        result.blocked.push({ path, id, name: g.metadata.name, errors });
      }
    }
    assert.ok(canonicalGraphBuilderAuthoringStringify(project) === base);
  }
  return { ...result, digest: digest.digest('hex') };
}

const seeds = createHash('sha256');
for (const task of suite.fixtures)
  seeds.update(captureEvaluationProject(materializeGraphBuilderEvaluationFixture(task)));
const run = await runGraphBuilderDevelopmentEvaluation({
  adapter: createGraphBuilderEvaluationAdapter({ executePolicy: replayEditingPolicy }),
  fixtureSet: suite,
  trialsPerFixture: 1,
  captureEditingSample: values.samples ? editingSampleWriter(values.samples) : undefined,
});
const tasks = run.observations.map((o, i) => ({
  id: o.fixtureId,
  verdict: run.scores[i].verdict,
  applied: o.outcome === 'success',
  reopened: o.reopened,
  preserved: o.projectPreserved,
  matched: o.changesMatched,
  checks: run.scores[i].examplesRequired,
  passed: run.scores[i].examplesPassed,
  inspection: o.inspection,
  diagnostics: o.diagnostics.map((d) => d.code),
}));
const existing = await titles(corpus),
  saved = await titles(designs);
const report = {
  runner: 'editing-replay-v1',
  suite: suite.fixtureSetVersion,
  policy: GRAPH_BUILDER_POLICY_VERSION,
  seeds: seeds.digest('hex'),
  tasks,
  existing,
  saved,
};
console.log(JSON.stringify(report, null, 2));
assert.deepEqual(
  tasks.filter((t) => t.verdict !== 'passed').map((t) => t.id),
  values.baseline ? ['edit-broken'] : [],
);
assert.equal(report.seeds, 'fba1bcb744018f24bdbacae4e1c2bd608acb39252c89048834115ab224f58282', 'Editing seed drift');
assert.equal(
  existing.digest,
  '0a933cd835aff7093777cafe2e8d12764b6116d2011445778ed3876726e34cb6',
  'Repository corpus drift',
);
assert.equal(saved.digest, 'cd459a15df66f661b68602b8262bccfb6f61941122a61a21d024fd14d965c0e1', 'Saved design drift');
assert.equal(saved.total, 17);
assert.equal(saved.ready, 17);
assert.equal(existing.total, 60);
assert.equal(existing.ready, values.baseline ? 48 : 59);
assert.deepEqual(
  existing.blocked.filter((g) => g.errors.includes('captured-port-resolution')).map((g) => g.name),
  ['Chat'],
);
