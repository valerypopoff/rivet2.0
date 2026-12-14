import { deserializeProject } from '@valerypopoff/rivet2-core/serialization';
import { NodeDatasetProvider } from '@valerypopoff/rivet2-node';
import echo from './release-echo.json' with { type: 'json' };
import type { WorkflowPublishedExecutionTarget } from './data-backend.js';
import { getManagedWorkflowProjectVirtualPath } from './virtual-paths.js';

// A two-segment system route can never resolve to a customer's single-segment
// endpoint, even on an older worker. No library lookup, upload or publication.
export const releaseEchoPath = '/-/release-echo';
export const releaseEchoId = echo.data.metadata.id;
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
