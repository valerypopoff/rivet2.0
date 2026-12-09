// Highest per-spec sum of passing case durations in hosted runs 46970467960,
// 47055264552 and 47062057792, rounded up to five seconds. These estimates
// balance work across runners; they never select or omit individual cases.
const weightedSpecs = [
  ['explicit-bundles.spec.ts', 185],
  ['bundle-merge.spec.ts', 280],
  ['bundle-comparison.spec.ts', 350],
  ['bundle-project-connections.spec.ts', 45],
  ['workflow-events.spec.ts', 85],
  ['modal-sizing.spec.ts', 20],
  ['deployment-status.spec.ts', 35],
  ['storage-retirement.spec.ts', 10],
  ['scheduled-runs.spec.ts', 200],
  ['fullscreen-output-search-paging.spec.ts', 30],
  ['hosted-modal-focus.spec.ts', 170],
  ['hosted-editor-search-shortcuts.spec.ts', 60],
  ['hosted-dashboard-contracts.spec.ts', 30],
  ['oauth-mechanics.spec.ts', 5],
  ['web-app-physical-ownership.spec.ts', 5],
  ['hosted-executor-origin.spec.ts', 115],
  ['project-bundle.spec.ts', 125],
  ['project-bundle-upload.spec.ts', 15],
  ['workflow-library-layout.spec.ts', 140],
  ['sidebar-name-wrapping.spec.ts', 25],
  ['streaming-nodes.spec.ts', 25],
  ['project-tree-activation.spec.ts', 235],
  ['project-preview-mode.spec.ts', 20],
  ['port-connection-warnings.spec.ts', 25],
  ['cross-project-subgraph-loading.spec.ts', 180],
  ['subgraph-bundle-scope.spec.ts', 25],
  ['data-bus-order.spec.ts', 20],
  ['passthrough-port-labels.spec.ts', 25],
  ['bundle-local-execution-history.spec.ts', 20],
  ['hosted-subgraph-auth.spec.ts', 265],
  ['remote-bundle-observation.spec.ts', 290],
  ['ha-latest-replay.spec.ts', 20],
  ['managed-debugger-channels.spec.ts', 265],
  ['ha-browser-contracts.spec.ts', 25],
  ['retained-browser-run.spec.ts', 15],
  ['recording-playback-history.spec.ts', 105],
  ['graph-deletion-references.spec.ts', 90],
  ['graph-cross-project-clipboard.spec.ts', 15],
  ['node-library-references.spec.ts', 30],
  ['published-revision-history.spec.ts', 155],
  ['project-settings-modal.spec.ts', 260],
  ['node-editor-ownership.spec.ts', 105],
  ['node-editor-lifecycle.spec.ts', 215],
  ['llm-temperature.spec.ts', 65],
  ['evaluation-history-paging.spec.ts', 45],
  ['evaluation-trial-orchestration.spec.ts', 20],
  ['partial-run-preload.spec.ts', 10],
  ['wire-viewport-culling.spec.ts', 40],
  ['tunnel-cache-retention.spec.ts', 5],
  ['run-statistics-modal.spec.ts', 90],
  ['run-recordings-modal.spec.ts', 825],
  ['graph-call-path-node.spec.ts', 15],
  ['comment-node-interaction.spec.ts', 20],
  ['run-cost-statistics.spec.ts', 95],
];

export const editorCiSpecs = Object.freeze(weightedSpecs.map(([spec]) => spec));
// This real PostgreSQL/MinIO/API/executor suite must not cold-start its four
// control workers alongside a second browser journey on the same runner.
const isolatedSpec = 'hosted-subgraph-auth.spec.ts';
const groups = Array.from({ length: 5 }, () => ({ specs: [], seconds: 0, workers: 2 }));
for (const [spec, seconds] of [...weightedSpecs]
  .filter(([spec]) => spec !== isolatedSpec)
  .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))) {
  const group = groups.reduce((best, candidate) => (candidate.seconds < best.seconds ? candidate : best));
  group.specs.push(spec);
  group.seconds += seconds;
}
groups.push({ specs: [isolatedSpec], seconds: weightedSpecs.find(([spec]) => spec === isolatedSpec)[1], workers: 1 });
export const editorCiShards = Object.freeze(
  groups.map((group) =>
    Object.freeze({
      specs: Object.freeze(group.specs.sort()),
      seconds: group.seconds,
      workers: group.workers,
    }),
  ),
);

/** No shard means the complete CI suite, preserving local commands. */
export function selectEditorCiShard(shard) {
  if (shard === undefined) return { specs: editorCiSpecs, workers: 2 };
  const index = ['1/6', '2/6', '3/6', '4/6', '5/6', '6/6'].indexOf(shard);
  if (index < 0) throw Error('RIVET_EDITOR_TEST_SHARD must be 1/6, 2/6, 3/6, 4/6, 5/6 or 6/6.');
  return editorCiShards[index];
}
