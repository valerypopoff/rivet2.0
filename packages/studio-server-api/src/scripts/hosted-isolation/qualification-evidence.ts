import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { percentile } from './latency-budget.js';
import { assertQualificationDispatch, type QualificationMemoryMiB } from './qualification-profile.js';

export const fixtures = ['plain', 'code', 'sequential', 'reference', 'service', 'tail', 'payload'];
export const comparisons = fixtures.length * 2 * 3 * 2;
export const iterations = 100000;
export const budgetMs = 3;
export const meetsBudget = (pooledDifference: number, upper: number) =>
  [pooledDifference, upper].every((value) => Number.isFinite(value) && value < budgetMs);

/** The original family remains 84. A predeclared follow-up can only tighten it. */
export function upperBound(differences: number[], correctionFamily = comparisons): number {
  assert.ok(Number.isSafeInteger(correctionFamily) && correctionFamily >= comparisons);
  assert.ok(differences.length >= 2 && differences.every(Number.isFinite));
  let state = 0x4f574e45;
  const sample: number[] = [];
  for (let i = 0; i < iterations; i++) {
    let sum = 0;
    for (let j = 0; j < differences.length; j++) {
      state ^= state << 13;
      state ^= state >>> 17;
      state ^= state << 5;
      sum += differences[(state >>> 0) % differences.length]!;
    }
    sample.push(sum / differences.length);
  }
  const offset = sample.reduce((minimum, value) => Math.min(minimum, value), 0);
  return (
    percentile(
      sample.map((value) => value - offset),
      1 - 0.05 / correctionFamily,
    ) + offset
  );
}

type Sample = { firstByte: number; full: number; lag: number; offeredFull: number; decode: number };
type Phase = {
  mode: string;
  storage: string;
  fixture: string;
  recorded: boolean;
  count: number;
  rate: number;
  samples: Sample[];
  errors: unknown[];
  error?: string;
  elapsedMs: number;
};
export type MatchedPhases = { direct: Phase[]; process: Phase[] };
export const readEvidenceJson = async (directory: string, file: string) =>
  JSON.parse(await fs.readFile(path.join(directory, file), 'utf8'));

export async function validateServerEvidence(
  directory: string,
  prefix: string,
  driver: string,
  memoryMiB: QualificationMemoryMiB,
  expectedRecordings: Record<string, number>,
): Promise<void> {
  const server = await readEvidenceJson(directory, `${prefix}-server.json`);
  const container = await readEvidenceJson(directory, `${prefix}-container.json`);
  assert.equal(server.passed, true, `${prefix}: incomplete server/recording/cleanup proof`);
  assert.equal(server.expectedCapacityUnavailable ?? 0, 0, 'Capacity diagnostics cannot qualify normal load.');
  assert.equal(server.mode, driver);
  assert.equal(server.storage, 'managed');
  assert.equal(server.workers, 32);
  assert.equal(server.limits.cpuMillicores, 2000);
  assert.equal(server.limits.memoryBytes, memoryMiB * 1024 ** 2);
  assert.equal(server.limits.pids, 512);
  assert.equal(server.limits.swapBytes, 0);
  assert.ok(
    Number.isFinite(server.resources.memoryPeak) &&
      server.resources.memoryPeak >= 0 &&
      server.resources.memoryPeak <= server.limits.memoryBytes,
  );
  assert.equal(server.remainingDatabasePools.pools, 0);
  assert.deepEqual(server.recordings, expectedRecordings);
  assert.equal(container.ExitCode, 0);
  assert.equal(container.OOMKilled, false);
  assert.equal(container.Running, false);
}

export async function readMatchedPhases(
  directory: string,
  blocks: number,
  fixture: string,
  recording: string,
): Promise<MatchedPhases> {
  const phases: MatchedPhases = { direct: [], process: [] };
  for (const driver of ['direct', 'process'] as const)
    for (let block = 0; block < blocks; block++) {
      const phase: Phase = await readEvidenceJson(directory, `block-${block}-${driver}-${fixture}-${recording}.json`);
      assert.equal(phase.count, 1000);
      assert.equal(phase.rate, recording === 'on' ? 20 : 100);
      assert.equal(phase.mode, driver);
      assert.equal(phase.storage, 'managed');
      assert.equal(phase.fixture, fixture);
      assert.equal(phase.recorded, recording === 'on');
      assert.equal(phase.error, undefined);
      assert.equal(phase.errors.length, 0);
      assert.equal(phase.samples.length, phase.count);
      assertQualificationDispatch(phase.samples.map((sample) => sample.lag));
      phases[driver].push(phase);
    }
  return phases;
}

export function comparePhases(
  phases: MatchedPhases,
  fixture: string,
  recording: string,
  correctionFamily = comparisons,
) {
  assert.equal(phases.direct.length, phases.process.length);
  const rows = [];
  for (const milestone of ['firstByte', 'full'] as const)
    for (const q of [0.5, 0.95, 0.99]) {
      const perBlock = (driver: 'direct' | 'process') =>
        phases[driver].map((phase) =>
          percentile(
            phase.samples.map((sample) => sample[milestone]),
            q,
          ),
        );
      const direct = perBlock('direct'),
        candidate = perBlock('process');
      const differences = candidate.map((value, index) => value - direct[index]!);
      const pooled = (driver: 'direct' | 'process') =>
        percentile(
          phases[driver].flatMap((phase) => phase.samples.map((sample) => sample[milestone])),
          q,
        );
      const directPooled = pooled('direct'),
        candidatePooled = pooled('process');
      const upperMs = upperBound(differences, correctionFamily);
      rows.push({
        fixture,
        recording,
        milestone,
        quantile: q,
        budgetMs,
        directMs: directPooled,
        processMs: candidatePooled,
        addedMs: candidatePooled - directPooled,
        blockMeanAddedMs: differences.reduce((sum, value) => sum + value, 0) / differences.length,
        upperMs,
        accepted: meetsBudget(candidatePooled - directPooled, upperMs),
        differences,
      });
    }
  return rows;
}

export function campaignEvidenceFiles(blocks = 10, focused = false): string[] {
  const names = [focused ? 'managed-focused-inputs.json' : 'managed-campaign-inputs.json'];
  for (let block = 0; block < blocks; block++)
    for (const driver of ['direct', 'process']) {
      const prefix = `block-${block}-${driver}`;
      names.push(`${prefix}-server.json`, `${prefix}-container.json`);
      for (const fixture of focused ? ['reference'] : fixtures)
        for (const recording of focused ? ['on'] : ['off', 'on']) names.push(`${prefix}-${fixture}-${recording}.json`);
    }
  if (!focused) names.push('analysis.json', 'campaign-status.json');
  return names.sort();
}

export async function analyzeCampaign(
  directory: string,
  memoryMiB: QualificationMemoryMiB,
  correctionFamily = comparisons,
) {
  const manifest = await readEvidenceJson(directory, 'managed-campaign-inputs.json');
  assert.match(manifest.image, /^sha256:[0-9a-f]{64}$/);
  assert.equal(manifest.phase, 'campaign');
  assert.equal(manifest.storage, 'managed');
  assert.equal(manifest.profiled, false);
  assert.equal(manifest.blocks, 10);
  assert.equal(manifest.samples, 1000);
  assert.equal(manifest.rateOff, 100);
  assert.equal(manifest.rateOn, 20);
  assert.equal(manifest.globalWarmup, 2000);
  assert.equal(manifest.memoryMiB ?? 4096, memoryMiB, 'Campaign memory profile differs from the selected gate.');
  for (let block = 0; block < 10; block++)
    for (const driver of ['direct', 'process'])
      await validateServerEvidence(
        directory,
        `block-${block}-${driver}`,
        driver,
        memoryMiB,
        Object.fromEntries([...fixtures, 'reference-child'].map((name) => [name, 1100])),
      );
  const rows = [];
  for (const fixture of fixtures)
    for (const recording of ['off', 'on'])
      rows.push(
        ...comparePhases(
          await readMatchedPhases(directory, 10, fixture, recording),
          fixture,
          recording,
          correctionFamily,
        ),
      );
  return {
    passed: rows.every((row) => row.accepted),
    image: manifest.image,
    method: 'paired block bootstrap of mean block percentiles; pooled difference also gated',
    blocks: 10,
    iterations,
    comparisons,
    offeredRequestsPerSecond: { unrecorded: 100, recorded: 20 },
    simultaneousConfidence: 0.95,
    budgetMs,
    budgetComparison: '<',
    memoryMiB,
    alphaPerComparison: 0.05 / correctionFamily,
    assumptions:
      'stationary exchangeable paired blocks; bootstrap bounds are estimates, not a guarantee for unmeasured workloads',
    rows,
  };
}
