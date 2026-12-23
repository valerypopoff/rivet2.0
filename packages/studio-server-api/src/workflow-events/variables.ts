import path from 'node:path';
import { z } from 'zod';
import type { WorkflowEventVariables } from '@valerypopoff/rivet-studio-server-shared/workflow-events-types.js';
import { VersionedSettingsRepository } from '../app-settings/settings-repository.js';
import {
  checkVariableReferences,
  type EventQueryDefinition,
  EventQueryError,
  eventLiteral,
  portableString,
  variableRules,
} from './query-definition.js';

const schema = z.strictObject({
  variables: z
    .array(
      z.strictObject({
        id: z.string().uuid(),
        name: z.string().trim().min(1).max(100).refine(portableString),
        value: eventLiteral,
      }),
    )
    .max(100),
});

export function parseEventVariables(input: unknown): WorkflowEventVariables {
  const parsed = schema.safeParse(input);
  if (!parsed.success || Buffer.byteLength(JSON.stringify(parsed.data)) > 256 * 1024)
    throw new EventQueryError('Use up to 100 named variables and 100 items per list. Keep variables within 256 KiB.');
  const { variables } = parsed.data;
  if (variables.some(({ value }) => Array.isArray(value) && value.some((v) => typeof v !== typeof value[0])))
    throw new EventQueryError('All items in a variable list must have the same type.');
  if (variables.some(({ value }) => Buffer.byteLength(JSON.stringify(value)) > 65536))
    throw new EventQueryError('Keep each variable within 64 KiB.');
  if (
    new Set(variables.map((v) => v.name.toLowerCase())).size !== variables.length ||
    new Set(variables.map((v) => v.id)).size !== variables.length
  )
    throw new EventQueryError('Use a unique name and ID for each variable.');
  return parsed.data;
}

export const eventVariablesRepository = new VersionedSettingsRepository<WorkflowEventVariables>({
  key: 'workflow event variables',
  currentVersion: 1,
  capturePerRequest: false,
  getPath: () =>
    path.join(
      process.env.RIVET_APP_DATA_ROOT?.trim() || path.resolve(process.cwd(), '../../.data/rivet-app'),
      'settings/workflow-event-variables.json',
    ),
  getDefault: () => ({ variables: [] }),
  parseStored: ({ variables }) => parseEventVariables({ variables }),
  serialize: ({ variables }) => ({ variables }),
});

// Resolve only fresh parser output, never the shared saved definition.
export async function bindEventVariables(...queries: EventQueryDefinition[]) {
  const groups = queries.map(variableRules).filter((rules) => rules.length);
  if (!groups.length) return;
  const { value } = await eventVariablesRepository.read();
  for (const rules of groups) checkVariableReferences(rules, value, { bind: true });
}

export async function savedVariableDependencies(queries: EventQueryDefinition[]) {
  const groups = queries.map(variableRules).filter((rules) => rules.length);
  if (!groups.length) return [];
  const { value, dependency } = await eventVariablesRepository.readDependency();
  for (const rules of groups) checkVariableReferences(rules, value);
  return [dependency];
}

export function checkVariableEdit(library: WorkflowEventVariables, query: EventQueryDefinition, owner: string) {
  checkVariableReferences(variableRules(query), library, { owner });
}
