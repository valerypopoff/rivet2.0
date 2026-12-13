import { SubGraphNodeImpl, type GraphId, type Project, type ProjectId } from '@valerypopoff/rivet2-node';

export function referenceProject(
  id: string,
  targets: string[] = [],
  versionAt?: (index: number) => 'published' | 'latest',
): Project {
  const main = 'main' as GraphId;
  const nodes = targets.map((target, index) => {
    const call = SubGraphNodeImpl.create();
    call.id = `call-${index}` as typeof call.id;
    call.data.targetProjectId = target as ProjectId;
    call.data.graphId = main;
    if (versionAt) call.data.targetVersion = versionAt(index);
    return call;
  });
  return {
    metadata: { id: id as ProjectId, title: id, description: '' },
    graphs: { [main]: { metadata: { id: main, name: 'Folder/Main' }, connections: [], nodes } },
  };
}
