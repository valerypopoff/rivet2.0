import path from 'node:path';

// Node owns test execution and accounting. Keep only its completed summaries;
// console output and test titles must not establish coverage.
export default async function* report(events) {
  const root = process.env.RIVET_CHECK_ROOT;
  const relative = (file) => path.relative(root, path.resolve(file)).replaceAll('\\', '/');
  const result = {
    id: process.env.RIVET_CHECK_ID,
    source: { sha: process.env.RIVET_CHECK_SHA, tree: process.env.RIVET_CHECK_TREE },
    runId: process.env.RIVET_LOCAL_TRANSITION_OWNER,
    platform: process.platform,
    runtime: process.version,
    cwd: relative(process.cwd()),
    config: process.env.TSX_TSCONFIG_PATH ? relative(process.env.TSX_TSCONFIG_PATH) : null,
    execArgv: process.execArgv,
    files: [],
  };
  for await (const { type, data } of events) {
    if (type !== 'test:summary') continue;
    const summary = { success: data.success, counts: data.counts };
    if (data.file) result.files.push({ file: relative(data.file), success: data.success });
    else result.summary = summary;
  }
  yield JSON.stringify(result) + '\n';
}
