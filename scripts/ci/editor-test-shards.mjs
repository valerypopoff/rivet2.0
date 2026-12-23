// Preserve earlier hosted bounds and the slowest passing case observations in
// same-source runs 47794066256 and 47797310798, rounded up to five seconds. These estimates
// balance work across runners; they never select or omit individual cases.
const weightedSpecs = [
  ['backend-restart.spec.ts', 120],
  ['explicit-bundles.spec.ts', 190],
  ['bundle-merge.spec.ts', 375],
  ['bundle-comparison.spec.ts', 350],
  ['bundle-project-connections.spec.ts', 45],
  ['workflow-events.spec.ts', 140],
  ['workflow-event-dashboard.spec.ts', 10],
  ['rivet-web-app.spec.ts', 30],
  ['add-node-menu.spec.ts', 10],
  ['graph-builder-edit-scope.spec.ts', 10],
  ['regex-match-node.spec.ts', 15],
  ['modal-sizing.spec.ts', 30],
  ['deployment-status.spec.ts', 35],
  ['storage-retirement.spec.ts', 10],
  ['managed-workflow-tree.spec.ts', 60],
  ['scheduled-runs.spec.ts', 200],
  ['fullscreen-output-search-paging.spec.ts', 30],
  ['hosted-modal-focus.spec.ts', 170],
  ['hosted-editor-search-shortcuts.spec.ts', 70],
  ['hosted-dashboard-contracts.spec.ts', 30],
  ['oauth-mechanics.spec.ts', 5],
  ['web-app-physical-ownership.spec.ts', 5],
  ['hosted-executor-origin.spec.ts', 125],
  ['project-bundle.spec.ts', 170],
  ['project-bundle-upload.spec.ts', 15],
  ['workflow-library-layout.spec.ts', 140],
  ['sidebar-name-wrapping.spec.ts', 30],
  ['streaming-nodes.spec.ts', 25],
  ['project-tree-activation.spec.ts', 310],
  ['project-preview-mode.spec.ts', 20],
  ['port-connection-warnings.spec.ts', 25],
  ['cross-project-subgraph-loading.spec.ts', 270],
  ['subgraph-bundle-scope.spec.ts', 35],
  ['data-bus-order.spec.ts', 20],
  ['passthrough-port-labels.spec.ts', 25],
  ['bundle-local-execution-history.spec.ts', 20],
  ['hosted-subgraph-auth.spec.ts', 265],
  ['remote-bundle-observation.spec.ts', 295],
  ['ha-latest-replay.spec.ts', 25],
  ['managed-debugger-channels.spec.ts', 270],
  // December 10 local complete file: 36.4s, including the real key-login startup.
  ['ha-browser-contracts.spec.ts', 40],
  ['retained-browser-run.spec.ts', 50],
  ['recording-playback-history.spec.ts', 105],
  ['graph-deletion-references.spec.ts', 115],
  ['graph-cross-project-clipboard.spec.ts', 15],
  ['node-library-references.spec.ts', 40],
  ['published-revision-history.spec.ts', 155],
  ['project-settings-modal.spec.ts', 260],
  ['node-editor-ownership.spec.ts', 105],
  ['node-editor-lifecycle.spec.ts', 215],
  ['llm-temperature.spec.ts', 65],
  // December 10 complete passing local files: 96.3s / 42.5s of test-case work.
  // Work hints include margin; hosted timings still need measurement.
  ['jev-nodes.spec.ts', 180],
  ['llm-credential-names.spec.ts', 90],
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
// These suites launch dedicated PostgreSQL, MinIO and API processes.
// Run them serially on the existing single-worker shard.
const isolatedSpecs = ['backend-restart.spec.ts', 'hosted-subgraph-auth.spec.ts', 'managed-workflow-tree.spec.ts'];
const groups = Array.from({ length: 6 }, () => ({ specs: [], seconds: 0, workers: 2 }));
for (const [spec, seconds] of [...weightedSpecs]
  .filter(([spec]) => !isolatedSpecs.includes(spec))
  .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))) {
  const group = groups.reduce((best, candidate) => (candidate.seconds < best.seconds ? candidate : best));
  group.specs.push(spec);
  group.seconds += seconds;
}
groups.push({
  specs: isolatedSpecs,
  seconds: weightedSpecs.reduce((total, [file, seconds]) => total + (isolatedSpecs.includes(file) ? seconds : 0), 0),
  workers: 1,
});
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
  const index = ['1/7', '2/7', '3/7', '4/7', '5/7', '6/7', '7/7'].indexOf(shard);
  if (index < 0) throw Error('RIVET_EDITOR_TEST_SHARD must be 1/7, 2/7, 3/7, 4/7, 5/7, 6/7 or 7/7.');
  return editorCiShards[index];
}
