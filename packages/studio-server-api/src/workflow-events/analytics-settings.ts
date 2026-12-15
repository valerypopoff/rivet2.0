import path from 'node:path';
import { z } from 'zod';
import type { AnalysisLibrary } from '@valerypopoff/rivet-studio-server-shared/workflow-events-analytics.js';
import type { WorkflowEventFilter } from '@valerypopoff/rivet-studio-server-shared/workflow-events-types.js';
import { VersionedSettingsRepository } from '../app-settings/settings-repository.js';
import { analysisColumnsSchema, compileAnalysis, parseAnalysis, typedFieldSchema } from './analytics.js';
import { EventQueryError, portableString, savedLookback } from './query.js';

const name = z.string().trim().min(1).max(100).refine(portableString);
const schema = z.strictObject({
  entities: z.array(typedFieldSchema.partial({ type: true }).extend({ name })).max(100),
  reports: z
    .array(
      z.strictObject({
        id: z.string().uuid(),
        name,
        last: savedLookback,
        columns: analysisColumnsSchema.optional(),
        query: z.unknown(),
        fields: z.array(typedFieldSchema).max(512),
      }),
    )
    .max(50),
});

export function parseAnalysisLibrary(input: unknown): AnalysisLibrary {
  const parsed = schema.safeParse(input);
  if (!parsed.success)
    throw new EventQueryError('Check entity and report names and fields. Use up to 100 entities and 50 reports.');
  const { entities, reports } = parsed.data;
  if (entities.some((e) => ['events', 'intervals'].includes(e.name.toLowerCase())))
    throw new EventQueryError('Choose an entity name other than Events or Intervals.');
  for (const items of [entities, reports]) {
    if (new Set(items.map((item) => item.name.toLowerCase())).size !== items.length)
      throw new EventQueryError('Use unique entity names and unique report names.');
  }
  const keys = new Set(entities.map((e) => JSON.stringify(e.field)));
  if (keys.size !== entities.length || new Set(reports.map((r) => r.id)).size !== reports.length)
    throw new EventQueryError('Duplicate entity field or report ID.');
  const saved = {
    entities,
    reports: reports.map((report) => {
      const query = parseAnalysis(report.query, report.columns);
      if (query.entity && !keys.has(JSON.stringify(query.entity)))
        throw new EventQueryError('A saved report needs this entity. Update or delete the report first.');
      if (Buffer.byteLength(JSON.stringify(query)) > 64 * 1024)
        throw new EventQueryError('The saved report exceeds the query request limit.');
      compileAnalysis(query);
      const types = new Map(report.fields.map(({ field, type }) => [JSON.stringify(field), type]));
      if (types.size !== report.fields.length) throw new EventQueryError('Duplicate report field.');
      if (query.breakdown?.kind === 'data' && !types.has(JSON.stringify(query.breakdown)))
        throw new EventQueryError('Include the breakdown field in the saved report.');
      const check = (rule: WorkflowEventFilter): void => {
        if ('rules' in rule) return rule.rules.forEach(check);
        const value = Array.isArray(rule.value) ? rule.value[0] : rule.value;
        const type =
          rule.field.kind === 'metadata'
            ? rule.field.name === 'runDurationMs'
              ? 'number'
              : 'string'
            : types.get(JSON.stringify(rule.field));
        if (!type || (value !== undefined && typeof value !== type))
          throw new EventQueryError('Saved field types must match report conditions.');
      };
      if (query.source.filter) check(query.source.filter);
      if (query.input?.field.kind === 'data' && types.get(JSON.stringify(query.input.field)) !== query.input.type)
        throw new EventQueryError('The property type does not match the saved field.');
      return { ...report, query };
    }),
  };
  if (Buffer.byteLength(JSON.stringify(saved)) > 256 * 1024)
    throw new EventQueryError('Saved analytics exceed 256 KiB.');
  return saved;
}

export const analysisRepository = new VersionedSettingsRepository<AnalysisLibrary>({
  key: 'workflow event analytics',
  currentVersion: 1,
  capturePerRequest: false,
  getPath: () =>
    path.join(
      process.env.RIVET_APP_DATA_ROOT?.trim() || path.resolve(process.cwd(), '../../.data/rivet-app'),
      'settings/workflow-event-analytics.json',
    ),
  getDefault: () => ({ entities: [], reports: [] }),
  parseStored: ({ entities, reports }) => parseAnalysisLibrary({ entities, reports }),
  serialize: ({ entities, reports }) => ({ entities, reports }),
});
