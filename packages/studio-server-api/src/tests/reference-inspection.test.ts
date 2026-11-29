import assert from 'node:assert/strict';
import test from 'node:test';
import { SubGraphNodeImpl, type Project, type GraphId, type ProjectId } from '@valerypopoff/rivet2-core';
import { inspectReferenceProject } from '../routes/workflows/reference-inspection.js';

function fixture() {
  const good = SubGraphNodeImpl.create();
  good.data.targetProjectId = 'target' as ProjectId;
  good.data.graphId = 'main' as GraphId;
  const bad = {
    ...good,
    id: 'bad' as typeof good.id,
    title: 'Missing code',
    type: 'nodePrefabInstance',
    data: { prefabId: 'lost' },
  };
  const project: Project = {
    metadata: { id: 'caller' as ProjectId, title: 'Caller', description: '' },
    graphs: {
      ['main' as GraphId]: {
        metadata: { id: 'main' as GraphId, name: 'Folder/Main' },
        connections: [],
        nodes: [bad, good],
      },
    },
    references: [{ id: 'declared' as ProjectId, title: 'Declared', hintPaths: [] }],
  };
  return { project, good, bad };
}
test('located failure preserves later direct calls and declared references without completing strict coverage', () => {
  const { project } = fixture();
  const result = inspectReferenceProject(project, 'caller');
  assert.deepEqual(result.targets, ['target', 'declared']);
  assert.equal(result.complete, false);
  assert.equal(result.canonical, null);
  assert.deepEqual(result.issues, [
    {
      code: 'missing-library-definition',
      component: 'project-targets',
      graphId: 'main',
      graphName: 'Folder/Main',
      nodeId: 'bad',
      nodeTitle: 'Missing code',
    },
  ]);
  project.graphs['main' as GraphId]!.nodes.reverse();
  assert.deepEqual(inspectReferenceProject(project, 'caller').targets, result.targets);
});
test('healthy strict targets remain authoritative; disabled links and graph-only errors retain their semantics', () => {
  const { project, good, bad } = fixture();
  bad.disabled = true;
  const local = SubGraphNodeImpl.create();
  local.data.targetVersion = 'invalid' as never;
  project.graphs['main' as GraphId]!.nodes.push(local);
  const result = inspectReferenceProject(project, 'caller');
  assert.equal(result.complete, true);
  const canonical = JSON.parse(result.canonical!);
  assert.equal(canonical.graphCalls, null);
  assert.deepEqual(canonical.projectTargets, [
    { projectId: 'target', version: 'latest' },
    { projectId: 'declared', version: 'project-reference' },
  ]);
  assert.deepEqual(result.targets, ['target', 'declared']);
  assert.equal(result.issues.length, 0);
  good.data.targetVersion = 'invalid' as never;
  assert.equal(inspectReferenceProject(project, 'caller').complete, false);
});
test('identity mismatch releases no project facts and diagnostics contain no node payload', () => {
  const { project, bad } = fixture();
  bad.data = { prefabId: 'lost', secretPrompt: 'must not leave worker' } as never;
  assert.deepEqual(inspectReferenceProject(project, 'other').targets, []);
  const result = inspectReferenceProject(project, 'caller');
  assert.ok(!JSON.stringify(result).includes('must not leave worker'));
  assert.equal(inspectReferenceProject(project, 'other').issues[0]!.code, 'identity-mismatch');
});
