import path from 'node:path';
import { z } from 'zod';
import { validateWorkflowEventString } from '@valerypopoff/rivet2-core';
import {
  WORKFLOW_EVENT_DEFAULT_COLUMNS,
  type SavedWorkflowEventQueries,
  type WorkflowEventFilter,
} from '../../../studio-server-shared/workflow-events-types.js';
import { VersionedSettingsRepository } from '../app-settings/settings-repository.js';
import { requireSettingsRecord } from '../app-settings/schema.js';
import { badRequest, createHttpError } from '../utils/httpError.js';
import { compileEventQuery, eventFieldSchema, parseEventQueryDefinition, savedLookback } from './query.js';

const collectionSchema = z.strictObject({
  queries: z
    .array(
      z.strictObject({
        id: z.string().uuid(),
        name: z.string().trim().min(1).max(100),
        last: savedLookback,
        definition: z.strictObject({
          query: z.unknown(),
          source: z.string().max(256),
          projectId: z.string().max(256),
          columns: z.array(z.union([z.enum(WORKFLOW_EVENT_DEFAULT_COLUMNS), eventFieldSchema])).max(1024),
          fieldTypes: z
            .array(
              z.strictObject({
                field: eventFieldSchema,
                type: z.enum(['string', 'number', 'boolean']),
              }),
            )
            .max(1024),
        }),
      }),
    )
    .max(50),
});

export function executableSavedQuery(definition: SavedWorkflowEventQueries['queries'][number]['definition']) {
  const { query } = definition;
  const controls: WorkflowEventFilter[] = [];
  for (const name of ['source', 'projectId'] as const)
    if (definition[name]) controls.push({ field: { kind: 'metadata', name }, operator: 'eq', value: definition[name] });
  if (!controls.length) return query;
  // Preserve OR groups and avoid an unnecessary level of nesting for AND.
  const { filter } = query;
  const rules = filter && 'rules' in filter && filter.combinator === 'and' ? filter.rules : filter ? [filter] : [];
  return { ...query, filter: { combinator: 'and' as const, rules: [...rules, ...controls] } };
}

function parseCollection(input: unknown): SavedWorkflowEventQueries {
  if (Buffer.byteLength(JSON.stringify(input) ?? '') > 256 * 1024) throw new Error('Saved queries exceed 256 KiB.');
  const collection = collectionSchema.parse(input);
  const ids = new Set<string>(),
    names = new Set<string>();
  const queries = collection.queries.map((item) => {
    if (ids.has(item.id) || names.has(item.name.toLowerCase())) throw new Error('Saved query names must be unique.');
    ids.add(item.id);
    names.add(item.name.toLowerCase());
    const query = parseEventQueryDefinition(item.definition.query);
    const columns = item.definition.columns.map((column) => JSON.stringify(column));
    if (new Set(columns).size !== columns.length) throw new Error('Duplicate saved columns.');
    validateWorkflowEventString(item.definition.source);
    validateWorkflowEventString(item.definition.projectId);
    if (
      query.cursor !== undefined ||
      query.limit !== undefined ||
      query.outcomeView !== undefined ||
      query.includeRunMetadata !== undefined
    )
      throw new Error('Save a query without pagination or transient outcome views.');
    const executable = executableSavedQuery({ ...item.definition, query });
    if (Buffer.byteLength(JSON.stringify(executable)) > 64 * 1024)
      throw new Error('Saved query exceeds the query request limit.');
    compileEventQuery(parseEventQueryDefinition(executable), { snapshot: '0:0:', epoch: '1970-01-01T00:00:00Z' }); // Validate only; never execute this placeholder view.
    const fields = new Map<string, string>();
    for (const entry of item.definition.fieldTypes) {
      const key = JSON.stringify(entry.field);
      if (fields.has(key)) throw new Error('Duplicate saved field type.');
      fields.set(key, entry.type);
    }
    const checkTypes = (filter: NonNullable<typeof query.filter>): void => {
      if ('rules' in filter) return filter.rules.forEach(checkTypes);
      if (filter.value === undefined) return;
      const value = Array.isArray(filter.value) ? filter.value[0] : filter.value;
      if (typeof value !== (fields.get(JSON.stringify(filter.field)) ?? 'string'))
        throw new Error('Saved comparison types must match their values.');
    };
    if (query.filter) checkTypes(query.filter);
    return { ...item, definition: { ...item.definition, query } };
  });
  return { queries };
}

/** Control-only definitions reuse managed settings persistence and revision guards. */
export const savedWorkflowEventQueriesRepository = new VersionedSettingsRepository<SavedWorkflowEventQueries>({
  key: 'workflow event queries',
  currentVersion: 2,
  migrations: {
    1: (stored) => {
      if (!Array.isArray(stored.queries)) throw new Error('Invalid saved queries.');
      return {
        ...stored,
        queries: stored.queries.map((value) => {
          const item = requireSettingsRecord(value, 'Invalid saved query.');
          const { column, ...definition } = requireSettingsRecord(item.definition, 'Invalid saved query definition.');
          const extra = eventFieldSchema.nullable().parse(column);
          return {
            ...item,
            definition: { ...definition, columns: [...WORKFLOW_EVENT_DEFAULT_COLUMNS, ...(extra ? [extra] : [])] },
          };
        }),
      };
    },
  },
  capturePerRequest: false,
  getPath: () =>
    path.join(
      process.env.RIVET_APP_DATA_ROOT?.trim() || path.resolve(process.cwd(), '../../.data/rivet-app'),
      'settings/workflow-event-queries.json',
    ),
  getDefault: () => ({ queries: [] }),
  parseStored: (stored) => parseCollection({ queries: stored.queries }),
  serialize: (value) => ({ queries: value.queries }),
});

export async function readSavedWorkflowEventQueries(): Promise<SavedWorkflowEventQueries> {
  return (await savedWorkflowEventQueriesRepository.read()).value;
}

export async function writeSavedWorkflowEventQueries(
  input: unknown,
  expectedRevision?: string,
): Promise<SavedWorkflowEventQueries> {
  if (!expectedRevision) throw createHttpError(428, 'Reload saved queries before saving.');
  let collection: SavedWorkflowEventQueries;
  try {
    collection = parseCollection(input);
  } catch (error) {
    throw badRequest(error instanceof z.ZodError ? 'Invalid saved query definition.' : (error as Error).message);
  }
  return (await savedWorkflowEventQueriesRepository.update(() => collection, expectedRevision)).value;
}
