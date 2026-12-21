import path from 'node:path';
import { z } from 'zod';
import type { SavedCombineQueries } from '@valerypopoff/rivet-studio-server-shared/workflow-events-combine.js';
import { VersionedSettingsRepository } from '../app-settings/settings-repository.js';
import { EventQueryError, portableString, savedLookback } from './query-definition.js';
import { parseCombine } from './combine-definition.js';
const envelope = z.strictObject({
  queries: z
    .array(
      z.strictObject({
        id: z.string().uuid(),
        name: z.string().trim().min(1).max(100).refine(portableString),
        last: savedLookback,
        definition: z.unknown(),
      }),
    )
    .max(50),
});
export function parseSavedCombine(input: unknown): SavedCombineQueries {
  const withinLimit = (value: unknown) => {
    if (Buffer.byteLength(JSON.stringify(value) ?? '') > 256 * 1024)
      throw new EventQueryError('Saved queries exceed 256 KiB.');
  };
  withinLimit(input);
  const result = envelope.safeParse(input);
  if (!result.success) throw new EventQueryError('Invalid saved Combine query.');
  const names = new Set<string>(),
    ids = new Set<string>();
  const saved = {
    queries: result.data.queries.map((item) => {
      const { id, name, definition } = item;
      if (ids.has(id) || names.has(name.toLowerCase()))
        throw new EventQueryError('Use unique saved query names and IDs.');
      ids.add(id);
      names.add(name.toLowerCase());
      return { ...item, definition: parseCombine(definition) };
    }),
  };
  // Inferred field types can enlarge accepted HTTP definitions. A saved row must also be readable on restore.
  withinLimit(saved);
  return saved;
}
let repository: VersionedSettingsRepository<SavedCombineQueries> | undefined;
/** Register only at control-plane composition, before managed settings bootstrap. */
export function getSavedCombineRepository() {
  return (repository ??= new VersionedSettingsRepository<SavedCombineQueries>({
    key: 'workflow event combinations',
    currentVersion: 1,
    capturePerRequest: false,
    getPath: () =>
      path.join(
        process.env.RIVET_APP_DATA_ROOT?.trim() || path.resolve(process.cwd(), '../../.data/rivet-app'),
        'settings/workflow-event-combinations.json',
      ),
    getDefault: () => ({ queries: [] }),
    parseStored: (stored) => parseSavedCombine({ queries: stored.queries }),
    serialize: (value) => ({ queries: value.queries }),
  }));
}
