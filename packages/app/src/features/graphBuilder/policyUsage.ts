export type GraphBuilderPolicyReservation = { inputTokens: number; outputTokens: number; costUsd?: number };

type Counters = Partial<GraphBuilderPolicyReservation>;

export type GraphBuilderPolicyUsage = Counters & {
  completeness: 'complete' | 'partial' | 'unavailable';
  /** Conservative allowances for missing counters. Never report these as measurements. */
  reservation?: GraphBuilderPolicyReservation;
};

export function usageCompleteness({
  inputTokens,
  outputTokens,
  costUsd,
}: Counters): GraphBuilderPolicyUsage['completeness'] {
  const count = [inputTokens, outputTokens, costUsd].filter((value) => value != null).length;
  return count === 0 ? 'unavailable' : count === 3 ? 'complete' : 'partial';
}

// Provider data is external. Read only own data fields, never accessors.
export function readPolicyField(value: unknown, name: string): unknown {
  if (!value || typeof value !== 'object') return;
  try {
    return Object.getOwnPropertyDescriptor(value, name)?.value;
  } catch {
    return undefined;
  }
}

function readCounters(value: unknown): Counters | undefined {
  if (!value || typeof value !== 'object') return;
  const inputTokens = readPolicyField(value, 'inputTokens');
  const outputTokens = readPolicyField(value, 'outputTokens');
  const costUsd = readPolicyField(value, 'costUsd');
  const validTokens = (count: unknown): count is number =>
    typeof count === 'number' && Number.isSafeInteger(count) && count >= 0;
  if (inputTokens !== undefined && !validTokens(inputTokens)) return;
  if (outputTokens !== undefined && !validTokens(outputTokens)) return;
  if (
    costUsd !== undefined &&
    (typeof costUsd !== 'number' || !Number.isFinite(costUsd) || costUsd < 0 || costUsd > Number.MAX_SAFE_INTEGER)
  )
    return;
  return {
    ...(inputTokens !== undefined && { inputTokens }),
    ...(outputTokens !== undefined && { outputTokens }),
    ...(costUsd !== undefined && { costUsd }),
  };
}

export function parsePolicyUsage(
  value: unknown,
  dispatched?: GraphBuilderPolicyReservation,
): GraphBuilderPolicyUsage | undefined {
  const counters = readCounters(value);
  if (!counters) return;
  const completeness = usageCompleteness(counters);
  if (readPolicyField(value, 'completeness') !== completeness) return;
  const reserved = readPolicyField(value, 'reservation');
  let reservation = completeness === 'complete' ? undefined : dispatched;
  if (reserved !== undefined) {
    const estimate = readCounters(reserved);
    if (estimate?.inputTokens === undefined || estimate.outputTokens === undefined) return;
    reservation = { ...estimate, inputTokens: estimate.inputTokens, outputTokens: estimate.outputTokens };
  }
  return { ...counters, completeness, ...(reservation && { reservation }) };
}

// Only the budget accounts for allowances. Traces and metrics report measured
// counters, which may be incomplete even when the combined total has all fields.
export function policyUsageTotals(attempts: readonly { usage: GraphBuilderPolicyUsage }[]) {
  const measured: Counters = {};
  const charged = { inputTokens: 0, outputTokens: 0, costUsd: 0 };
  let complete = 0;
  let unavailable = 0;
  let costUnknown = false;
  for (const { usage } of attempts) {
    if (usage.completeness === 'complete') complete++;
    if (usage.completeness === 'unavailable') unavailable++;
    if (usage.costUsd === undefined) costUnknown = true;
    for (const key of ['inputTokens', 'outputTokens', 'costUsd'] as const) {
      const value = usage[key];
      if (value !== undefined) measured[key] = (measured[key] ?? 0) + value;
      charged[key] += value ?? usage.reservation?.[key] ?? 0;
    }
  }
  const completeness: GraphBuilderPolicyUsage['completeness'] =
    unavailable === attempts.length ? 'unavailable' : complete === attempts.length ? 'complete' : 'partial';
  return { measured: { ...measured, completeness }, charged, costUnknown };
}
