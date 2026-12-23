import { mkdirSync, writeFileSync } from 'node:fs';
import { deserializeProject } from '@valerypopoff/rivet2-core';
import { shouldProtectVirtualGraphSecretField } from '../../src/features/graphBuilder/virtualGraphWorkspace.js';
// Only synthetic editing projects may be saved. Keep the host state, model
// traffic and provider settings out of these files and refuse sensitive fields.
export function editingSampleWriter(name: string, credential?: string) {
  if (!/^[a-z0-9-]{1,64}$/.test(name)) throw new Error('Invalid sample set name.');
  const parent = new URL('../../../../artifacts/graph-builder-evaluation/samples/', import.meta.url);
  const dir = new URL(name + '/', parent);
  mkdirSync(parent, { recursive: true });
  mkdirSync(dir);
  function sensitive(value: unknown): boolean {
    if (typeof value === 'string') return !!credential && value.includes(credential);
    return (
      typeof value === 'object' &&
      value !== null &&
      Object.entries(value).some(([k, v]) => shouldProtectVirtualGraphSecretField(k, v) || sensitive(v))
    );
  }
  return (key: string, before: string, after: string) => {
    if (!/^edit-[a-z-]+-[1-9][0-9]*$/.test(key)) throw new Error('Expected an editing sample.');
    for (const source of [before, after]) {
      if (credential && source.includes(credential)) return;
      const [project] = deserializeProject(source);
      if (project.metadata.id !== 'editing-project' || sensitive(project)) return;
    }
    for (const [side, source] of [
      ['before', before],
      ['after', after],
    ] as const) {
      writeFileSync(new URL(key + '-' + side + '.rivet-project', dir), source, { flag: 'wx' });
    }
  };
}
