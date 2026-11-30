import { percentile } from './latency-budget.js';

export type QualificationMemoryMiB = 4096 | 8192;

/** The original constrained profile remains explicit and reproducible. Selecting
 * the larger deployment profile must not turn an old 4-GiB failure into a pass. */
export function readQualificationMemoryMiB(value?: string): QualificationMemoryMiB {
  if (value === undefined || value === '4096') return 4096;
  if (value === '8192') return 8192;
  throw new Error('Qualification memory profile must be 4096 or 8192 MiB.');
}

/** Apply the same generator-validity gate after each phase and during offline
 * analysis, so an invalid phase cannot waste the remaining campaign. */
export function assertQualificationDispatch(lag: readonly number[]): void {
  if (percentile(lag, 0.99) > 5) throw new Error('Generator p99 dispatch lag exceeded 5 ms');
  if (lag.some((value) => value > 50)) throw new Error('Generator maximum dispatch lag exceeded 50 ms');
}
