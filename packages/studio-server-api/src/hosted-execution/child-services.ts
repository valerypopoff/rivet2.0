import type { DatasetProvider, NodeCreateProcessorOptions, Project } from '@valerypopoff/rivet2-node';
import { createWorkflowEventSink } from '@valerypopoff/rivet2-node';
import type { ExecutionCapabilities } from './protocol.js';

export type ServiceCall = <T>(method: string, args: unknown[]) => Promise<T>;
export function childRuntimeServices(
  call: ServiceCall,
  caps: ExecutionCapabilities,
): Pick<
  NodeCreateProcessorOptions,
  | 'datasetProvider'
  | 'workflowEventReader'
  | 'workflowEventSink'
  | 'storedValueStore'
  | 'externalFunctions'
  | 'nativeApi'
  | 'projectReferenceLoader'
  | 'subgraphProjectLoader'
  | 'llmProfileHealthStore'
  | 'onSubgraphProjectRun'
> {
  const dataset = (id: string): DatasetProvider => ({
    getDatasetMetadata: (...args) => call(`${id}.getDatasetMetadata`, args),
    getDatasetsForProject: (...args) => call(`${id}.getDatasetsForProject`, args),
    getDatasetData: (...args) => call(`${id}.getDatasetData`, args),
    putDatasetData: (...args) => call(`${id}.putDatasetData`, args),
    putDatasetRow: (...args) => call(`${id}.putDatasetRow`, args),
    putDatasetMetadata: (...args) => call(`${id}.putDatasetMetadata`, args),
    clearDatasetData: (...args) => call(`${id}.clearDatasetData`, args),
    deleteDataset: (...args) => call(`${id}.deleteDataset`, args),
    knnDatasetRows: (...args) => call(`${id}.knnDatasetRows`, args),
    exportDatasetsForProject: (...args) => call(`${id}.exportDatasetsForProject`, args),
  });
  const providers = new WeakMap<Project, DatasetProvider>();
  return {
    ...(caps.workflowEventReads ? { workflowEventReader: (query) => call('events.query', [query]) } : {}),
    ...(caps.workflowEvents
      ? {
          workflowEventSink: createWorkflowEventSink((event, remainingMs) =>
            call('events.append', [event, remainingMs]),
          ),
        }
      : {}),
    datasetProvider: dataset(caps.dataset),
    ...(caps.parentCalls
      ? { externalFunctions: { callParent: (_context, ...args) => call('parent.call', args) } }
      : {}),
    ...(caps.storedValues
      ? {
          storedValueStore: {
            get: (key: string) => call('stored.get', [key]),
            set: (
              key: string,
              value: Parameters<NonNullable<NodeCreateProcessorOptions['storedValueStore']>['set']>[1],
            ) => call<void>('stored.set', [key, value]),
          },
        }
      : {}),
    nativeApi: {
      readTextFile: (...args) => call('native.readTextFile', args),
      writeTextFile: (...args) => call('native.writeTextFile', args),
      readdir: (...args) => call('native.readdir', args),
      exec: (...args) => call('native.exec', args),
      readBinaryFile: async (...args) => {
        const value = await call<{ bytes: Uint8Array; type: string }>('native.readBinaryFile', args);
        return new Blob([new Uint8Array(value.bytes)], { type: value.type });
      },
    },
    ...(caps.references
      ? {
          projectReferenceLoader: {
            async loadProject(...args) {
              const value = await call<{ project: Project; dataset?: string }>('reference.load', args);
              if (value.dataset) providers.set(value.project, dataset(value.dataset));
              return value.project;
            },
            getDatasetProvider: (project) => providers.get(project),
          } as NonNullable<NodeCreateProcessorOptions['projectReferenceLoader']>,
        }
      : {}),
    ...(caps.subgraphs
      ? {
          subgraphProjectLoader: {
            async loadTarget(...args) {
              const { dataset: id, ...resolved } = await call<
                Awaited<ReturnType<NonNullable<NodeCreateProcessorOptions['subgraphProjectLoader']>['loadTarget']>> & {
                  dataset?: string;
                }
              >('subgraph.load', args);
              return { ...resolved, ...(id ? { datasetProvider: dataset(id) } : {}) };
            },
            validateTarget: (...args) => call<void>('subgraph.validate', args),
          } as NonNullable<NodeCreateProcessorOptions['subgraphProjectLoader']>,
        }
      : {}),
    ...(caps.health
      ? {
          llmProfileHealthStore: {
            begin: (...args) => call('health.begin', args),
            finish: (...args) => call('health.finish', args),
            renew: (...args) => call('health.renew', args),
            reset: (...args) => call('health.reset', args),
            list: (...args) => call('health.list', args),
          } as NonNullable<NodeCreateProcessorOptions['llmProfileHealthStore']>,
        }
      : {}),
  };
}
