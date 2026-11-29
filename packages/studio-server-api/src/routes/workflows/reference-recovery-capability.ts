import type { WorkflowReferenceRecoveryCapability } from '@valerypopoff/rivet-studio-server-shared/workflow-types.js';
import { getApiRuntimeProfile } from '../../runtime-profile.js';

/** Shared by capability reporting and admission; never authorizes combined execution. */
export function readReferenceRecoveryCapability(supported = true): WorkflowReferenceRecoveryCapability {
  if (getApiRuntimeProfile() !== 'control')
    return { protocol: 1, available: false, reason: 'separate-control-required' };
  if (process.env.RIVET_REFERENCE_RECOVERY_ENABLED !== '1')
    return { protocol: 1, available: false, reason: 'not-enabled' };
  return supported ? { protocol: 1, available: true } : { protocol: 1, available: false, reason: 'unavailable' };
}
