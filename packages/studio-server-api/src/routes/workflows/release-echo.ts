import { deserializeProject } from '@valerypopoff/rivet2-core/serialization';
import { NodeDatasetProvider } from '@valerypopoff/rivet2-node';
import echo from './release-echo.json' with { type: 'json' };
import { releaseEchoId } from './endpoint-names.js';
import type { WorkflowPublishedExecutionTarget } from './data-backend.js';
import { getManagedWorkflowProjectVirtualPath } from './virtual-paths.js';

export { releaseEchoId, releaseEchoPath } from './endpoint-names.js';
export const releaseEchoTarget: WorkflowPublishedExecutionTarget = {
  async load() {
    const [project, attachedData] = deserializeProject(JSON.stringify(echo));
    return {
      project,
      attachedData,
      datasetProvider: new NodeDatasetProvider([]),
      projectVirtualPath: getManagedWorkflowProjectVirtualPath(releaseEchoId + '.rivet-project'),
      revisionKey: releaseEchoId,
    };
  },
};
