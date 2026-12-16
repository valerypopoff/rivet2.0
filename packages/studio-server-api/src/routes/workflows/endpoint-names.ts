import { badRequest } from '../../utils/httpError.js';
import echo from './release-echo.json' with { type: 'json' };

// This two-segment system route records the bundled workflow ID in the name field.
export const releaseEchoPath = '/-/release-echo';
export const releaseEchoId = echo.data.metadata.id;

export function normalizeStoredEndpointName(value: string): string {
  const trimmed = value.trim();

  if (!trimmed) {
    return '';
  }

  if (!/^[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*$/.test(trimmed)) {
    throw badRequest('Endpoint name must contain only letters, numbers, and hyphens');
  }

  return trimmed;
}

export function normalizeWorkflowEndpointLookupName(value: string): string {
  return normalizeStoredEndpointName(value).toLowerCase();
}
