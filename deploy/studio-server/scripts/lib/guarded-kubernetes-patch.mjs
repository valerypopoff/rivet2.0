import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual as equal } from 'node:util';

const canonical = (value) =>
  Array.isArray(value)
    ? value.map(canonical)
    : value && typeof value === 'object'
      ? Object.fromEntries(
          Object.keys(value)
            .sort()
            .map((key) => [key, canonical(value[key])]),
        )
      : value;
export const objectDigest = (value) =>
  createHash('sha256')
    .update(JSON.stringify(canonical(value)))
    .digest('hex');

export function writeBasis(resource) {
  const copy = structuredClone(resource);
  delete copy.status;
  delete copy.metadata.resourceVersion;
  const fields = copy.metadata.managedFields?.filter((entry) => entry.subresource !== 'status');
  if (fields?.length) copy.metadata.managedFields = fields;
  else delete copy.metadata.managedFields;
  return copy;
}

export class ResourceVersionConflict extends Error {}

// For acknowledgement after a write, the API also owns generation and field
// bookkeeping. All user/Helm metadata, identity and the full spec must match.
export function effectDigest(resource, spec = resource.spec, annotations = resource.metadata.annotations ?? {}) {
  const copy = writeBasis(resource);
  delete copy.metadata.generation;
  delete copy.metadata.managedFields;
  copy.metadata.annotations = annotations;
  copy.spec = spec;
  return objectDigest(copy);
}

// Supplying resourceVersion to storage preserves the version precondition and
// gives a stale writer an explicit Conflict instead of a generic JSON-test 422.
export async function sendGuardedPatch(kube, args, current, changes) {
  const patch = [
    { op: 'test', path: '/metadata/uid', value: current.metadata.uid },
    { op: 'replace', path: '/metadata/resourceVersion', value: current.metadata.resourceVersion },
    ...changes,
  ];
  const { exitCode, stderr = '' } = await kube([...args, '--type=json', '-p', JSON.stringify(patch)], {
    allowFailure: true,
  });
  if (exitCode === 0) return;
  if (
    exitCode === 1 &&
    /^Error from server \(Conflict\): Operation cannot be fulfilled on [^\r\n]+: the object has been modified; please apply your changes to the latest version and try again$/.test(
      stderr.trim(),
    )
  )
    throw new ResourceVersionConflict('Kubernetes rejected a stale resource version');
  throw Error(`Guarded Kubernetes patch failed (exit ${exitCode}): ${stderr.trim()}`);
}

// Only a confirmed optimistic-lock rejection allows another dispatch. An
// unknown response can be reconciled by observing the exact owned effect.
export async function writeGuarded({ current, read, write, active, applied }) {
  const basis = writeBasis(current);
  for (let attempt = 0; ; attempt++) {
    active();
    try {
      await write(current);
      return;
    } catch (error) {
      const conflict = error instanceof ResourceVersionConflict;
      if ((conflict && attempt === 1) || (!conflict && !applied)) throw error;
      active();
      const next = await read();
      active();
      if (!conflict) {
        if (applied(next)) return;
        throw error;
      }
      assert.ok(
        next.metadata.resourceVersion !== current.metadata.resourceVersion && equal(writeBasis(next), basis),
        'Configuration or ownership changed, or no new resource version was observed',
      );
      current = next;
    }
  }
}
