import { createHttpError, type HttpError } from '../../utils/httpError.js';

export type WorkflowFailureCode =
  | 'workflow_state_changed'
  | 'workflow_destination_conflict'
  | 'workflow_project_mismatch'
  | 'workflow_publication_missing';

/** Enumerable primitives retain identity across the worker boundary. */
export function workflowFailure(code: WorkflowFailureCode, message: string): HttpError {
  return createHttpError(409, message, { code, expose: true });
}
export function hasWorkflowFailure(error: unknown, ...codes: WorkflowFailureCode[]): boolean {
  return !!error && typeof error === 'object' && codes.includes((error as { code?: WorkflowFailureCode }).code!);
}
