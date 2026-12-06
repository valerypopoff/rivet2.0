import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

const limit = 512;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const unique = (values) => values.length === new Set(values).size;
const sorted = (rows) => rows.map((row) => JSON.stringify(row)).sort();

// The sentinel row distinguishes truncation from a complete catalog, without reading blobs or recording bodies.
const rows = (table, columns) => `(SELECT coalesce(json_agg(r.v),'[]') FROM
  (SELECT json_build_array(${columns}) AS v FROM public.${table} LIMIT ${limit + 1}) r)`;
export const catalogSql = `BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL statement_timeout='5s';
SELECT json_build_object('folders',${rows('workflow_folders', 'relative_path,namespace_id,parent_relative_path,bundle_id')},
 'projects',${rows('workflows', 'relative_path,workflow_id,folder_relative_path,current_draft_revision_id')},
 'revisions',${rows('workflow_revisions', 'revision_id,workflow_id')},
 'treeNeedsBackfill',EXISTS(SELECT 1 FROM public.workflows w JOIN public.workflow_revisions r
 ON r.revision_id=w.current_draft_revision_id AND r.workflow_id=w.workflow_id WHERE
 r.stats_graph_count IS NULL OR r.stats_total_node_count IS NULL OR r.stats_web_app_count IS NULL));
COMMIT;`;
class CatalogMismatch extends Error {}
function match(a, b, reason) {
  if (!isDeepStrictEqual(a, b)) throw new CatalogMismatch(reason);
}

// Only allow reasons owned by this module into the report. Never serialize an
// HTTP body, stderr, a failed assertion's actual value, or a credential.
export async function compareQuarantineCatalog({ inspection, owner, database, tree, exports: readExports }) {
  const { namespaceUid, registryUid, operationId, originalTerminalHash, applicationUid } = inspection;
  const base = {
    protocol: 1,
    operationId,
    namespaceUid,
    registryUid,
    applicationUid,
    originalTerminalHash,
    resetAuthorized: false,
    qualificationPassed: false,
  };
  let phase = 'original fixture acknowledgements';
  try {
    assert.equal(inspection.outcome, 'quarantine-observed');
    assert.equal(inspection.observedZeroActiveRuns, true);
    const entries = inspection.recovery.fixtureCreations;
    const folder = inspection.fixtureFolder;
    assert.ok(folder.path === operationId && uuid.test(folder.id));
    assert.ok(
      Array.isArray(entries) &&
        entries.length > 0 &&
        entries.length <= limit &&
        unique(entries.map((e) => e.requestId)),
    );
    const projects = [],
      exported = [];
    for (const e of entries) {
      assert.ok(uuid.test(e.requestId) && uuid.test(e.receipt?.id));
      if (e.kind === 'project') {
        const { id, relativePath, revisionId } = e.receipt;
        assert.ok(
          uuid.test(revisionId) &&
            relativePath.startsWith(folder.path + '/') &&
            /^[^/\\]+\.rivet-project$/.test(relativePath.slice(folder.path.length + 1)),
        );
        projects.push({ id, relativePath, revisionId });
      } else {
        assert.ok(e.kind === 'export' && e.receipt.id === e.requestId && ['latest', 'published'].includes(e.version));
        exported.push({ id: e.receipt.id, relativePath: e.relativePath });
      }
    }
    assert.ok(projects.length && unique(projects.map((p) => p.id)) && unique(projects.map((p) => p.relativePath)));
    assert.ok(exported.every((e) => projects.some((p) => p.relativePath === e.relativePath)));
    phase = 'storage and backend identities';
    const before = await owner();
    phase = 'complete read-only PostgreSQL catalog';
    const db = await database(before);
    for (const [key, n] of [
      ['folders', 4],
      ['projects', 4],
      ['revisions', 2],
    ]) {
      assert.ok(
        Array.isArray(db[key]) && db[key].length <= limit && db[key].every((r) => Array.isArray(r) && r.length === n),
      );
    }
    match(db.folders, [[folder.path, folder.id, '', null]], 'folder ownership differs');
    match(
      sorted(db.projects.map(([p, id, parent]) => [p, id, parent])),
      sorted(projects.map((p) => [p.relativePath, p.id, folder.path])),
      'project ownership differs',
    );
    const revisions = new Map(db.revisions);
    if (
      !unique(db.revisions.map((r) => r[0])) ||
      !db.revisions.every(([rev, id]) => uuid.test(rev) && projects.some((p) => p.id === id)) ||
      !projects.every((p) => revisions.get(p.revisionId) === p.id) ||
      !db.projects.every(([, id, , rev]) => revisions.get(rev) === id)
    )
      throw new CatalogMismatch('revision ownership differs');
    phase = 'tree read would backfill legacy statistics';
    assert.equal(db.treeNeedsBackfill, false);
    phase = 'complete authenticated staging project tree';
    const t = await tree();
    assert.ok(
      typeof t.root === 'string' &&
        Array.isArray(t.projects) &&
        Array.isArray(t.folders) &&
        !t.nextCursor &&
        !t.truncated,
    );
    match([t.projects.length, t.folders.length], [0, 1], 'tree contains unexpected root entries');
    const [f] = t.folders;
    assert.ok(Array.isArray(f.folders) && Array.isArray(f.projects) && f.projects.length <= limit);
    match(
      [f.relativePath, f.namespaceId, f.bundleId, f.folders.length],
      [folder.path, folder.id, null, 0],
      'tree folder differs',
    );
    match(
      sorted(f.projects.map((p) => [p.relativePath, p.id, f.relativePath, p.revisionId])),
      sorted(db.projects),
      'tree and database project identities differ',
    );
    phase = 'complete staging export inventory';
    const keys = await readExports(before);
    assert.ok(Array.isArray(keys) && keys.length <= limit);
    const prefix = createHash('sha256').update(before.installation).digest('hex') + '/';
    const archives = new Map();
    for (const key of keys) {
      const [id, file, ...extra] = key.startsWith(prefix) ? key.slice(prefix.length).split('/') : [];
      if (
        !uuid.test(id) ||
        extra.length ||
        !(
          file === 'status.json' ||
          (file?.startsWith('archive-') && file.endsWith('.zip') && uuid.test(file.slice(8, -4)))
        )
      )
        throw new CatalogMismatch('foreign export object');
      const files = archives.get(id) ?? [];
      files.push(file);
      archives.set(id, files);
    }
    if ([...archives.keys()].some((id) => !exported.some((e) => e.id === id)))
      throw new CatalogMismatch('unrecorded export ID');
    phase = 'original export is no longer observable';
    assert.equal(archives.size, exported.length);
    if ([...archives.values()].some((files) => files.length !== 2 || !files.includes('status.json') || !unique(files)))
      throw new CatalogMismatch('export manifest or archive differs');
    phase = 'unchanged storage and backend identities';
    match(await owner(), before, 'storage or backend owner changed');
    return { ...base, outcome: 'catalog-matched', projects: projects.length, exports: exported.length };
  } catch (error) {
    return {
      ...base,
      outcome: error instanceof CatalogMismatch ? 'foreign-or-changed' : 'incomplete',
      reason: error instanceof CatalogMismatch ? error.message : phase,
    };
  }
}
