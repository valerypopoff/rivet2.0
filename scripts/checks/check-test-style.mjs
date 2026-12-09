import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sourceReadingTestAllowlist } from './source-reading-test-allowlist.mjs';
import { isTestFile, isTestSupport, reviewTestSources } from './test-style-policy.mjs';

const repoRoot = fileURLToPath(new URL('../../', import.meta.url));
// A fixture-read exception is intentionally local and reviewable. It is only
// for black-box serialized projects, test-owned generated artifacts, or published
// documentation assets; never use it to assert production implementation text.

function getCandidateSources() {
  return execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard'], {
    cwd: repoRoot,
    encoding: 'utf8',
  })
    .split(/\r?\n/)
    .filter((file) => isTestFile(file.replaceAll('\\', '/')) || isTestSupport(file.replaceAll('\\', '/')));
}

const sources = new Map();

for (const file of getCandidateSources()) {
  const absolutePath = join(repoRoot, file);
  if (!existsSync(absolutePath)) {
    continue;
  }

  sources.set(file.replaceAll('\\', '/'), readFileSync(absolutePath, 'utf8'));
}
const {
  focused: focusedTests,
  skipped: skippedTests,
  sourceReading: sourceReadingTests,
  violations: newSourceReadingTests,
  stale: staleSourceReadingAllowlist,
} = reviewTestSources(sources, sourceReadingTestAllowlist);

if (focusedTests.length > 0) {
  console.error('Focused tests are not allowed. Remove .only from:');
  for (const file of focusedTests) {
    console.error(`- ${file}`);
  }
  process.exitCode = 1;
} else {
  console.log('No committed focused tests found.');
}

if (newSourceReadingTests.length > 0) {
  console.error('New source-reading tests are not allowed:');
  for (const file of newSourceReadingTests) console.error(`- ${file}`);
  process.exitCode = 1;
}
if (staleSourceReadingAllowlist.length > 0) {
  console.error('Remove migrated or deleted tests from the source-reading allowlist:');
  for (const file of staleSourceReadingAllowlist) console.error(`- ${file}`);
  process.exitCode = 1;
}

if (sourceReadingTests.length > 0) {
  console.log(`Reviewed source-reading migration queue (${sourceReadingTests.length}, new entries fail):`);
  for (const file of sourceReadingTests) {
    console.log(`- ${file}`);
  }
} else {
  console.log('No source-reading tests found.');
}

if (skippedTests.length > 0) {
  console.log(`Skipped test files (${skippedTests.length}, report only):`);
  for (const file of skippedTests) {
    console.log(`- ${file}`);
  }
} else {
  console.log('No skipped tests found.');
}
