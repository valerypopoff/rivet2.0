import assert from 'node:assert/strict';
import { startHaWorkflowTraffic } from './ha-workflow-traffic.mjs';

// A retained qualification has at most two sequential traffic phases. Leave
// room in the inventory for its seed, browser and held-request witnesses.
export const RETAINED_TRAFFIC_PHASE_MAX = 300;
export const RETAINED_TRAFFIC_MAX = 2 * RETAINED_TRAFFIC_PHASE_MAX;
export const RETAINED_TRAFFIC_INITIAL_SAMPLES = 100;

export function retainedTrafficSchedule(operation, now = Date.now) {
  assert.ok(operation?.retainedApplication, 'Retained traffic requires an owned retained operation');
  const deadline = Date.parse(operation.expiresAt);
  assert.ok(Number.isFinite(deadline) && deadline > now(), 'Retained traffic requires a future operation deadline');
  const budget = {
    maximum: RETAINED_TRAFFIC_PHASE_MAX,
    initialSamples: RETAINED_TRAFFIC_INITIAL_SAMPLES,
    deadline: operation.expiresAt,
    attempts: 0,
  };
  return {
    budget,
    admit() {
      assert.ok(now() < deadline, 'Retained traffic observation deadline expired');
      assert.ok(budget.attempts < budget.maximum, 'Retained workflow traffic budget exhausted');
      budget.attempts++;
    },
    delay() {
      if (budget.attempts < budget.initialSamples) return 25;
      // Spread the remaining requests through the approved window, rather than
      // exhausting the budget and silently ending continuity observation early.
      return Math.max(25, Math.ceil((deadline - now()) / (budget.maximum - budget.attempts + 1)) + 1);
    },
  };
}

export function startRetainedWorkflowTraffic(gate, baseUrl, phase, onFailure) {
  const schedule = retainedTrafficSchedule(gate.operation);
  let traffic;
  traffic = startHaWorkflowTraffic(
    {
      requestWorkflow(...args) {
        schedule.admit();
        return gate.requestWorkflow(...args);
      },
    },
    baseUrl,
    phase,
    () => {
      traffic?.stopAdmission();
      onFailure?.();
    },
    schedule.delay,
  );
  traffic.report.probeBudget = schedule.budget;
  return traffic;
}

export function startQualificationWorkflowTraffic(gate, ...args) {
  return gate.operation?.retainedApplication
    ? startRetainedWorkflowTraffic(gate, ...args)
    : startHaWorkflowTraffic(gate, ...args);
}
