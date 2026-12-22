import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { editorCiShards, editorCiSpecs, selectEditorCiShard } from './editor-test-shards.mjs';

// test-style: fixture-read: retained hosted observations are independent budget evidence.
const timing = JSON.parse(
  readFileSync(new URL('./fixtures/editor-ci-timings-2026-12-07.json', import.meta.url), 'utf8'),
);

test('measured editor work retains headroom on every hosted shard', () => {
  // New regressions use estimates until their first hosted measurements.
  // never rewrite historical timing evidence to claim an unobserved duration.
  const estimated = new Map([
    ['backend-restart.spec.ts', 120],
    ['managed-workflow-tree.spec.ts', 60],
    ['workflow-event-dashboard.spec.ts', 10],
    ['rivet-web-app.spec.ts', 30],
    ['add-node-menu.spec.ts', 10],
    ['graph-builder-edit-scope.spec.ts', 10],
    ['regex-match-node.spec.ts', 15],
  ]);
  assert.deepEqual([...timing.specs.map(({ file }) => file), ...estimated.keys()].sort(), [...editorCiSpecs].sort());
  const measured = new Map(
    timing.specs.map(({ file, caseCount, caseWorkSeconds }) => {
      assert.ok(Number.isSafeInteger(caseCount) && caseCount > 0);
      assert.ok(Number.isFinite(caseWorkSeconds) && caseWorkSeconds > 0);
      return [file, caseWorkSeconds];
    }),
  );
  const overBudget = editorCiShards.flatMap((shard, index) => {
    const seconds = shard.specs.reduce((total, file) => total + (measured.get(file) ?? estimated.get(file)), 0);
    const workBudget = 12 * 60 * shard.workers * 0.75;
    return seconds > workBudget ? [{ shard: index + 1, seconds, workBudget }] : [];
  });
  assert.deepEqual(overBudget, [], 'Observed case work exceeds the hosted budget with headroom');
});

test('hosted matrix and clean local selection cover the same editor shards', () => {
  // test-style: fixture-read: the hosted matrix is the serialized execution contract.
  const workflow = readFileSync(
    new URL('../../.github/workflows/studio-server-verification-jobs.yml', import.meta.url),
    'utf8',
  );
  const selected = [...workflow.matchAll(/- shard: (\d+\/\d+)/g)].map((match) => match[1]);
  const expected = editorCiShards.map((_, index) => `${index + 1}/${editorCiShards.length}`);
  assert.deepEqual(selected, expected);
  for (const shard of selected) {
    assert.ok(selectEditorCiShard(shard).specs.length > 0);
  }
});

test('ordinary browser configuration excludes only the explicitly managed fixture tag', async () => {
  const { default: configuration } = await import('../../packages/studio-server-web/playwright.ci.config.ts');
  assert.ok(configuration.grepInvert.test('workflow persistence @managed-workflow-events'));
  assert.equal(configuration.grepInvert.test('reusable browser startup'), false);
  assert.equal(configuration.grepInvert.test('workflow events ordinary query'), false);
});
