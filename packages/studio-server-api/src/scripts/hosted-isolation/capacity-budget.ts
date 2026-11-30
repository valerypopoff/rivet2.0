type MemoryObservation = {
  rss: number;
  peakRss?: number;
  cgroupCurrent?: number;
  cgroupPeak?: number;
};

/** Peak overruns cannot be erased by later collection or worker cleanup. The
 * extra reserve applies only to current usage before starting another worker. */
export function capacityBudgetFailure(
  memory: MemoryObservation,
  budgetBytes: number,
  startupReserveBytes = 0,
): 'memory-budget-exceeded' | 'insufficient-startup-headroom' | undefined {
  const current = Math.max(memory.rss, memory.cgroupCurrent ?? 0);
  const peak = Math.max(current, memory.peakRss ?? 0, memory.cgroupPeak ?? 0);
  if (peak > budgetBytes) return 'memory-budget-exceeded';
  if (current + startupReserveBytes > budgetBytes) return 'insufficient-startup-headroom';
  return undefined;
}
