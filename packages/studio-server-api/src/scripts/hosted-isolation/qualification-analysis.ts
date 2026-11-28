import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { assertQualificationDispatch, readQualificationMemoryMiB } from './qualification-profile.js';
import {
  analyzeCampaign,
  budgetMs,
  campaignEvidenceFiles,
  comparePhases,
  comparisons,
  fixtures,
  iterations,
  meetsBudget,
  readEvidenceJson,
  readMatchedPhases,
  upperBound,
  validateServerEvidence,
} from './qualification-evidence.js';

async function writeAnalysis(directory: string, options: string[] = []) {
  const reportPath = path.join(directory, 'analysis.json');
  // Invalidate an earlier pass before reading inputs. A failed or interrupted
  // rerun must never leave a stale green result as its current report.
  await fs.writeFile(reportPath, JSON.stringify({ passed: false, status: 'in-progress' }));
  let report;
  try {
    assert.ok(
      options.length <= 1 && options.every((value) => /^--memory-mib=\d+$/.test(value)),
      'Invalid analysis options.',
    );
    const memoryMiB = readQualificationMemoryMiB(options[0]?.slice('--memory-mib='.length));
    report = await analyzeCampaign(directory, memoryMiB);
  } catch (error) {
    report = { passed: false, status: 'invalid-evidence', error: String(error) };
  }
  await fs.writeFile(reportPath, JSON.stringify(report, null, 2));
  return report;
}

// One authorized continuation. Reserve a full 84-bound family for each of the
// initial, combined and fresh-only analyses, including selection of the case.
// The original failed report is never overwritten.
const focusedBlocks = 20;
const focusedCorrectionFamily = comparisons * 3;
const isFocusedCase = (row: { fixture: string; recording: string }) =>
  row.fixture === 'reference' && row.recording === 'on';
async function hashEvidence(directory: string, names: string[]) {
  const hashes = [];
  for (const file of names)
    hashes.push({
      file,
      sha256: createHash('sha256')
        .update(await fs.readFile(path.join(directory, file)))
        .digest('hex'),
    });
  return hashes;
}
async function writeFocusedAnalysis(directory: string, options: string[] = []) {
  const reportPath = path.join(directory, 'focused-analysis.json');
  await fs.writeFile(reportPath, JSON.stringify({ passed: false, status: 'in-progress' }));
  let report;
  try {
    assert.equal(options.length, 0, 'Focused analysis accepts no overrides.');
    const manifest = await readEvidenceJson(directory, 'managed-focused-inputs.json');
    for (const [key, value] of Object.entries({
      phase: 'focused',
      storage: 'managed',
      profiled: false,
      blocks: focusedBlocks,
      samples: 1000,
      rateOff: 100,
      rateOn: 20,
      globalWarmup: 2000,
      memoryMiB: 8192,
      fixture: 'reference',
      recorded: true,
      looks: 2,
      boundFamilies: 3,
      correctionFamily: focusedCorrectionFamily,
    }))
      assert.equal(manifest[key], value, `Unexpected focused-study ${key}`);
    assert.match(manifest.primaryDirectory, /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/);
    const primary = await fs.realpath(path.join(directory, '..', manifest.primaryDirectory));
    const study = await fs.realpath(directory);
    assert.equal(path.dirname(primary), path.dirname(study), 'Primary evidence must be a sibling directory.');
    assert.notEqual(primary, study);
    const primaryFiles = campaignEvidenceFiles();
    assert.deepEqual(
      manifest.primaryFiles.map((entry: { file: string }) => entry.file),
      primaryFiles,
    );
    assert.deepEqual(
      await hashEvidence(primary, primaryFiles),
      manifest.primaryFiles,
      'Frozen primary evidence changed.',
    );
    const focusedFiles = campaignEvidenceFiles(focusedBlocks, true);
    const focusedHashes = await hashEvidence(directory, focusedFiles);
    const primaryManifest = await readEvidenceJson(primary, 'managed-campaign-inputs.json');
    for (const key of ['image', 'postgres', 'objectStore']) {
      assert.match(manifest[key], /^sha256:[0-9a-f]{64}$/);
      assert.equal(manifest[key], primaryManifest[key], `Focused-study ${key} identity changed.`);
    }
    const original = await analyzeCampaign(primary, 8192);
    assert.deepEqual(
      original,
      await readEvidenceJson(primary, 'analysis.json'),
      'Primary report does not match raw evidence.',
    );
    assert.equal(original.passed, false, 'This continuation is for the preserved failed campaign.');
    assert.ok(
      original.rows.filter((row) => !row.accepted).every(isFocusedCase),
      'Unrelated primary failures cannot be omitted.',
    );
    const initial = await analyzeCampaign(primary, 8192, focusedCorrectionFamily);
    const expectedRecordings = Object.fromEntries(
      [...fixtures, 'reference-child'].map((name) => [
        name,
        name === 'reference' || name === 'reference-child' ? 1100 : 0,
      ]),
    );
    for (let block = 0; block < focusedBlocks; block++)
      for (const driver of ['direct', 'process'])
        await validateServerEvidence(directory, `block-${block}-${driver}`, driver, 8192, expectedRecordings);
    const oldPhases = await readMatchedPhases(primary, 10, 'reference', 'on');
    const freshPhases = await readMatchedPhases(directory, focusedBlocks, 'reference', 'on');
    const confirmationRows = comparePhases(freshPhases, 'reference', 'on', focusedCorrectionFamily);
    const combinedRows = comparePhases(
      {
        direct: [...oldPhases.direct, ...freshPhases.direct],
        process: [...oldPhases.process, ...freshPhases.process],
      },
      'reference',
      'on',
      focusedCorrectionFamily,
    );
    const rows = [...initial.rows.filter((row) => !isFocusedCase(row)), ...combinedRows];
    assert.equal(rows.length, comparisons);
    assert.equal(confirmationRows.length, 6);
    assert.deepEqual(
      await hashEvidence(primary, primaryFiles),
      manifest.primaryFiles,
      'Primary evidence changed during analysis.',
    );
    assert.deepEqual(
      await hashEvidence(directory, focusedFiles),
      focusedHashes,
      'Focused evidence changed during analysis.',
    );
    const passed = [...rows, ...confirmationRows].every((row) => row.accepted);
    report = {
      passed,
      status: passed ? 'passed' : 'failed-latency',
      image: manifest.image,
      method: original.method,
      initialCampaignPassed: false,
      initialComparisons: comparisons,
      finalComparisons: rows.length + confirmationRows.length,
      correctionFamily: focusedCorrectionFamily,
      boundFamilies: 3,
      simultaneousConfidence: 0.95,
      alphaPerComparison: 0.05 / focusedCorrectionFamily,
      iterations,
      budgetMs,
      budgetComparison: '<',
      memoryMiB: 8192,
      blocks: { initial: 10, fresh: focusedBlocks, combinedReference: 10 + focusedBlocks },
      assumptions: original.assumptions,
      scope:
        'Unchanged runtime; original matrix plus fresh recorded-reference confirmation. No production qualification.',
      rows,
      confirmationRows,
      primaryEvidence: manifest.primaryFiles,
      focusedEvidence: focusedHashes,
    };
  } catch (error) {
    report = { passed: false, status: 'invalid-evidence', error: String(error) };
  }
  await fs.writeFile(reportPath, JSON.stringify(report, null, 2));
  return report;
}

async function testFocusedAnalysis() {
  const primary = await fs.mkdtemp(path.join(os.tmpdir(), 'rivet-qualification-primary-'));
  const focused = await fs.mkdtemp(path.join(os.tmpdir(), 'rivet-qualification-focused-'));
  const image = `sha256:${'a'.repeat(64)}`;
  const storage = { image, postgres: `sha256:${'b'.repeat(64)}`, objectStore: `sha256:${'c'.repeat(64)}` };
  const manifest = {
    ...storage,
    storage: 'managed',
    profiled: false,
    samples: 1000,
    rateOff: 100,
    rateOn: 20,
    globalWarmup: 2000,
    memoryMiB: 8192,
  };
  const write = (dir: string, file: string, value: unknown) =>
    fs.writeFile(path.join(dir, file), JSON.stringify(value));
  const phase = (driver: string, fixture: string, recording: string, value: number) => ({
    mode: driver,
    storage: 'managed',
    fixture,
    recorded: recording === 'on',
    count: 1000,
    rate: recording === 'on' ? 20 : 100,
    errors: [],
    elapsedMs: 50000,
    samples: Array(1000).fill({ firstByte: value, full: value + 0.1, lag: 0, offeredFull: value + 0.1, decode: 0 }),
  });
  try {
    for (const [dir, blocks, subset] of [
      [primary, 10, false],
      [focused, focusedBlocks, true],
    ] as const) {
      for (let block = 0; block < blocks; block++)
        for (const driver of ['direct', 'process']) {
          const prefix = `block-${block}-${driver}`;
          await write(dir, `${prefix}-server.json`, {
            passed: true,
            mode: driver,
            storage: 'managed',
            workers: 32,
            limits: { cpuMillicores: 2000, memoryBytes: 8192 * 1024 ** 2, pids: 512, swapBytes: 0 },
            resources: { memoryPeak: 1 },
            remainingDatabasePools: { pools: 0 },
            recordings: Object.fromEntries(
              [...fixtures, 'reference-child'].map((name) => [
                name,
                !subset || name === 'reference' || name === 'reference-child' ? 1100 : 0,
              ]),
            ),
          });
          await write(dir, `${prefix}-container.json`, { ExitCode: 0, OOMKilled: false, Running: false });
          for (const fixture of subset ? ['reference'] : fixtures)
            for (const recording of subset ? ['on'] : ['off', 'on']) {
              let value = driver === 'direct' ? 1 : 1.75;
              // Unfavorable old pairs remain in the combined result. Their
              // uncertainty fails the first study while pooled shifts stay small.
              if (
                !subset &&
                fixture === 'reference' &&
                recording === 'on' &&
                ((block === 0 && driver === 'process') || (block === 1 && driver === 'direct'))
              )
                value = 9;
              if (!subset && fixture === 'reference' && recording === 'on' && block === 2)
                value = driver === 'direct' ? 5 : 5.75;
              await write(dir, `${prefix}-${fixture}-${recording}.json`, phase(driver, fixture, recording, value));
            }
        }
    }
    await write(primary, 'managed-campaign-inputs.json', { ...manifest, phase: 'campaign', blocks: 10 });
    const original = await analyzeCampaign(primary, 8192);
    assert.equal(original.passed, false);
    await write(primary, 'analysis.json', original);
    await write(primary, 'campaign-status.json', { status: 'failed-latency' });
    const primaryFiles = await hashEvidence(primary, campaignEvidenceFiles());
    const focusedManifest = {
      ...manifest,
      phase: 'focused',
      blocks: focusedBlocks,
      fixture: 'reference',
      recorded: true,
      looks: 2,
      boundFamilies: 3,
      correctionFamily: focusedCorrectionFamily,
      primaryDirectory: path.basename(primary),
      primaryFiles,
    };
    await write(focused, 'managed-focused-inputs.json', focusedManifest);
    const good = await writeFocusedAnalysis(focused);
    assert.equal(good.passed, true, JSON.stringify(good));
    assert.ok(good.rows && good.confirmationRows);
    assert.equal(good.rows.length, 84);
    assert.equal(good.confirmationRows.length, 6);
    assert.ok(good.rows.filter(isFocusedCase).every((row) => row.differences.length === 30));
    assert.equal(good.alphaPerComparison, 0.05 / 252);
    assert.deepEqual(await hashEvidence(primary, campaignEvidenceFiles()), primaryFiles);
    for (let block = 0; block < focusedBlocks; block++)
      await write(
        focused,
        `block-${block}-process-reference-on.json`,
        phase('process', 'reference', 'on', block ? 2 : 4),
      );
    const badTail = await writeFocusedAnalysis(focused);
    assert.equal(badTail.passed, false);
    assert.ok(
      badTail.rows?.every((row) => row.accepted),
      'This case must isolate the fresh-only guard.',
    );
    assert.ok(badTail.confirmationRows?.some((row) => !row.accepted));
    for (const change of [
      { correctionFamily: 84 },
      { primaryFiles: primaryFiles.map((entry, i) => (i ? entry : { ...entry, sha256: '0'.repeat(64) })) },
    ]) {
      await write(focused, 'managed-focused-inputs.json', { ...focusedManifest, ...change });
      await write(focused, 'focused-analysis.json', { passed: true, stale: true });
      const invalid = await writeFocusedAnalysis(focused);
      assert.equal(invalid.passed, false);
      assert.equal(invalid.status, 'invalid-evidence');
      assert.deepEqual(await readEvidenceJson(focused, 'focused-analysis.json'), invalid);
    }
    await write(focused, 'focused-analysis.json', { passed: true, stale: true });
    const invalidOptions = await writeFocusedAnalysis(focused, ['--unknown']);
    assert.equal(invalidOptions.status, 'invalid-evidence');
    assert.equal(invalidOptions.passed, false);
    assert.deepEqual(await readEvidenceJson(focused, 'focused-analysis.json'), invalidOptions);
  } finally {
    for (const dir of [focused, primary]) {
      // Both are fresh, flat mkdtemp fixtures; do not recurse into computed paths.
      for (const file of await fs.readdir(dir)) await fs.unlink(path.join(dir, file));
      await fs.rmdir(dir);
    }
  }
}

if (process.argv.includes('--self-test')) {
  assertQualificationDispatch([5]);
  assertQualificationDispatch([...Array<number>(999).fill(0), 50]);
  assert.throws(() => assertQualificationDispatch([5.001]), /p99 dispatch lag/);
  assert.throws(() => assertQualificationDispatch([...Array<number>(999).fill(0), 50.001]), /maximum dispatch lag/);
  for (const lag of [[], [Number.NaN], [-1]]) assert.throws(() => assertQualificationDispatch(lag), /Latency samples/);
  assert.equal(upperBound(Array(10).fill(0.75)), 0.75);
  assert.equal(upperBound(Array(10).fill(2)), 2);
  assert.equal(upperBound(Array(10).fill(-0.5)), -0.5);
  assert.ok(upperBound([0, 0, 0, 0, 0, 0, 0, 0, 0, 10]) > 1);
  assert.equal(meetsBudget(2.99, 2.99), true);
  assert.equal(meetsBudget(3, 2.99), false);
  assert.equal(meetsBudget(2.99, 3), false);
  assert.equal(meetsBudget(0, Number.NaN), false);
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'rivet-qualification-analysis-'));
  const reportPath = path.join(directory, 'analysis.json');
  const manifestPath = path.join(directory, 'managed-campaign-inputs.json');
  const serverPath = path.join(directory, 'block-0-direct-server.json');
  const containerPath = path.join(directory, 'block-0-direct-container.json');
  try {
    await fs.writeFile(reportPath, JSON.stringify({ passed: true, stale: true }));
    const report = await writeAnalysis(directory);
    assert.equal(report.passed, false);
    assert.ok('status' in report && report.status === 'invalid-evidence');
    assert.deepEqual(JSON.parse(await fs.readFile(reportPath, 'utf8')), report);
    assert.equal('stale' in report, false);
    const manifest = {
      image: `sha256:${'a'.repeat(64)}`,
      phase: 'campaign',
      storage: 'managed',
      profiled: false,
      blocks: 10,
      samples: 1000,
      rateOff: 100,
      rateOn: 20,
      globalWarmup: 2000,
      memoryMiB: 4096,
    };
    await fs.writeFile(manifestPath, JSON.stringify(manifest));
    for (const [options, expected] of [
      [['--memory-mib=8192'], /memory profile differs/],
      [['--memory-mib=8193'], /memory profile must be/],
      [['--unknown'], /Invalid analysis options/],
    ] as const) {
      await fs.writeFile(reportPath, JSON.stringify({ passed: true, stale: true }));
      const failed = await writeAnalysis(directory, [...options]);
      assert.equal(failed.passed, false);
      assert.ok('error' in failed);
      assert.match(failed.error, expected);
      assert.deepEqual(JSON.parse(await fs.readFile(reportPath, 'utf8')), failed);
    }
    await fs.writeFile(manifestPath, JSON.stringify({ ...manifest, memoryMiB: 8192 }));
    await fs.writeFile(serverPath, JSON.stringify({ passed: true, expectedCapacityUnavailable: 1 }));
    await fs.writeFile(containerPath, '{}');
    const capacity = await writeAnalysis(directory, ['--memory-mib=8192']);
    assert.equal(capacity.passed, false);
    assert.ok('error' in capacity);
    assert.match(capacity.error, /Capacity diagnostics cannot qualify normal load/);
  } finally {
    for (const file of [reportPath, manifestPath, serverPath, containerPath]) await fs.rm(file, { force: true });
    await fs.rmdir(directory);
  }
  console.log(
    'Paired shifts, strict 3-ms boundary, stale-report rejection and qualification-profile isolation passed.',
  );
  await testFocusedAnalysis();
  console.log(
    'Focused confirmation retains every old pair, rejects fresh tail failures, tampering and weaker corrections.',
  );
} else if (process.argv[2] === '--focused') {
  const directory = process.argv[3];
  assert.ok(directory, 'Supply --focused <frozen study directory>.');
  const report = await writeFocusedAnalysis(directory, process.argv.slice(4));
  console.log(JSON.stringify(report, null, 2));
  if (!report.passed) process.exitCode = 1;
} else {
  const directory = process.argv[2];
  assert.ok(directory, 'Supply the frozen campaign directory.');
  const options = process.argv.slice(3);
  const report = await writeAnalysis(directory, options);
  console.log(
    JSON.stringify(
      'rows' in report
        ? { passed: report.passed, comparisons, failed: report.rows.filter((row) => !row.accepted) }
        : report,
      null,
      2,
    ),
  );
  if (!report.passed) process.exitCode = 1;
}
