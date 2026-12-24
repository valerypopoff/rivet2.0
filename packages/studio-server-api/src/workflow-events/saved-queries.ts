import path from 'node:path';
import { z } from 'zod';
import { validateWorkflowEventString } from '@valerypopoff/rivet2-core';
import type { SavedCombineQueries } from '@valerypopoff/rivet-studio-server-shared/workflow-events-combine.js';
import {
  WORKFLOW_EVENT_DEFAULT_COLUMNS,
  eventMetadataType,
  eventValueType,
  calculationOperators,
  comparisonRows,
  maxComparisonSeries,
  visitQueryComparisons,
  type EventComparison,
  type SavedWorkflowEventQuery,
  type SavedWorkflowEventQueries,
} from '../../../studio-server-shared/workflow-events-types.js';
import { VersionedSettingsRepository } from '../app-settings/settings-repository.js';
import { requireSettingsRecord } from '../app-settings/schema.js';
import { badRequest, createHttpError } from '../utils/httpError.js';
import { calculationIssue, resolveComparisonSeries, usesCombinedRows } from '../workflow-event-comparison.js';
import { COMBINE_QUALIFIED } from './combine-release.js';
import { getSavedCombineRepository } from './combine-settings.js';
import { savedVariableDependencies } from './variables.js';
import {
  typedFieldSchema,
  checkEventRange,
  EventQueryError,
  eventBucketSchema,
  eventFieldSchema,
  parseEventQueryDefinition,
  portableString,
  savedEventDetails,
  scopeEventQuery,
} from './query-definition.js';

const comparisonSchema = z.strictObject({
  mode: z.literal('compare'),
  from: z.string().datetime({ offset: true }),
  to: z.string().datetime({ offset: true }),
  timeBucket: eventBucketSchema,
  series: z
    .array(
      z.strictObject({
        queryId: z.string().uuid(),
        rows: z.enum(comparisonRows).optional(),
        label: z.string().trim().min(1).max(100).refine(portableString).optional(),
      }),
    )
    .min(2)
    .max(maxComparisonSeries),
  calculations: z
    .array(
      z.strictObject({
        operator: z.enum(calculationOperators),
        label: z.string().trim().min(1).max(96).refine(portableString),
        left: z.number().int().nonnegative(),
        right: z.number().int().nonnegative(),
      }),
    )
    .min(1)
    .max(maxComparisonSeries)
    .optional(),
  includeSources: z.boolean().optional(),
});

export function parseComparison(input: unknown): EventComparison {
  const parsed = comparisonSchema.safeParse(input);
  if (!parsed.success)
    throw new EventQueryError(
      `Choose 2–${maxComparisonSeries} saved summaries or combined row counts, valid calculations and a period.`,
    );
  const issue = calculationIssue(parsed.data);
  if (issue) throw new EventQueryError(issue);
  checkEventRange(parsed.data);
  return parsed.data;
}

const collectionSchema = z.strictObject({
  queries: z
    .array(
      z.strictObject({
        ...savedEventDetails,
        definition: z.union([
          comparisonSchema,
          z.strictObject({
            query: z.unknown(),
            source: z.string().max(256),
            projectId: z.string().max(256),
            columns: z.array(z.union([z.enum(WORKFLOW_EVENT_DEFAULT_COLUMNS), eventFieldSchema])).max(1024),
            fieldTypes: z.array(typedFieldSchema).max(1024),
          }),
        ]),
      }),
    )
    .max(50),
});

export function executableSavedQuery(definition: SavedWorkflowEventQuery['definition']) {
  return scopeEventQuery(definition.query, definition);
}

export async function comparisonSources(
  comparison: EventComparison,
  queries: SavedWorkflowEventQueries['queries'],
  combineEnabled = COMBINE_QUALIFIED,
) {
  const { from, to, timeBucket } = comparison;
  const needsCombine = usesCombinedRows(comparison);
  if (needsCombine && !combineEnabled) throw new EventQueryError('Combine events is unavailable on this server.');
  const combined = needsCombine ? (await getSavedCombineRepository().read()).value.queries : [];
  const sources = resolveComparisonSeries(comparison, queries, combined);
  if (typeof sources === 'string') throw new EventQueryError(sources);
  return sources.map((source) => {
    const { label } = source;
    if ('rows' in source) {
      const { queryId, rows, definition } = source;
      return { label, queryId, rows, query: { ...definition, from, to, timeBucket } };
    }
    return { label, query: { ...executableSavedQuery(source.definition), from, to, timeBucket } };
  });
}

export function checkComparisonReferences(
  { queries }: SavedWorkflowEventQueries,
  combined: SavedCombineQueries['queries'],
) {
  for (const { name, definition } of queries) {
    if (!('series' in definition)) continue;
    const sources = resolveComparisonSeries(definition, queries, combined, '“' + name + '”');
    if (typeof sources === 'string') throw new EventQueryError(sources);
  }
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
    if ('series' in item.definition) {
      checkEventRange(item.definition);
      return { ...item, definition: item.definition };
    }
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
    // Project and source controls can push a valid filter over its size or nesting budget.
    if (executable !== query) parseEventQueryDefinition(executable);
    const fields = new Map<string, string>();
    for (const entry of item.definition.fieldTypes) {
      const key = JSON.stringify(entry.field);
      if (fields.has(key)) throw new Error('Duplicate saved field type.');
      fields.set(key, entry.type);
    }
    visitQueryComparisons(query, (filter) => {
      if (filter.value === undefined) return;
      const fallback = filter.field.kind === 'metadata' ? eventMetadataType(filter.field.name) : 'string';
      if (eventValueType(filter.value) !== (fields.get(JSON.stringify(filter.field)) ?? fallback))
        throw new Error('Saved comparison types must match their values.');
    });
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
  const dependencies = await savedVariableDependencies(
    collection.queries.flatMap(({ definition }) => ('query' in definition ? [definition.query] : [])),
  );
  const usesCombine = collection.queries.some(({ definition }) => usesCombinedRows(definition));
  const combined = usesCombine && COMBINE_QUALIFIED ? await getSavedCombineRepository().readDependency() : undefined;
  checkComparisonReferences(collection, combined?.value.queries ?? []);
  if (combined) dependencies.push(combined.dependency);
  return (await savedWorkflowEventQueriesRepository.update(() => collection, expectedRevision, dependencies)).value;
}
