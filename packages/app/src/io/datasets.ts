import { type Project, deserializeDatasets, serializeDatasets } from '@valerypopoff/rivet2-core';
import { validateEvaluationDataset, type EvaluationDataset } from '@valerypopoff/rivet2-evaluations';
import { allowDataFileNeighbor } from '../utils/tauri.js';
import { type AppDatasetProvider, type PathPolicyProvider } from '../providers/ProvidersContext.js';
import { nativeExists, nativeReadTextFile } from '../utils/platform/fs.js';

// Match Path::with_extension in the native scope check. Only the final
// filename can supply the extension, even inside a ".rivet-projects" folder.
function datasetsPath(projectPath: string) {
  const start = Math.max(projectPath.lastIndexOf('/'), projectPath.lastIndexOf('\\')) + 1;
  const dot = projectPath.lastIndexOf('.');
  const name = projectPath.slice(start);
  if (!name || name === '.' || (dot > start && projectPath.slice(dot).toLowerCase() !== '.rivet-project')) {
    throw new Error('Choose a project file with the .rivet-project extension.');
  }
  return `${dot > start ? projectPath.slice(0, dot) : projectPath}.rivet-data`;
}

export async function prepareDatasetsFile(
  projectFilePath: string,
  project: Project,
  datasetProvider: AppDatasetProvider,
  pathPolicy?: PathPolicyProvider,
) {
  const path = datasetsPath(projectFilePath);
  const datasets = await datasetProvider.exportDatasetsForProject(project.metadata.id);
  await (pathPolicy?.allowDataFileNeighbor ?? allowDataFileNeighbor)(projectFilePath);

  // Clear an existing sidecar when its last dataset is deleted. Legacy
  // evaluations migrate to the library and are never serialized back here.
  if (!datasets.length && !(await nativeExists(path))) return undefined;
  return { path, contents: serializeDatasets(datasets) };
}

/** Parse the sidecar without changing the selected project's dataset state. */
export async function readDatasetsFile(
  projectFilePath: string,
  project: Project,
  pathPolicy?: PathPolicyProvider,
): Promise<{ datasets: ReturnType<typeof deserializeDatasets>; evaluationDatasets: EvaluationDataset[] }> {
  const datasetsFilePath = datasetsPath(projectFilePath);
  await (pathPolicy?.allowDataFileNeighbor ?? allowDataFileNeighbor)(projectFilePath);

  if (!(await nativeExists(datasetsFilePath))) {
    return { datasets: [], evaluationDatasets: [] };
  }

  const fileContents = await nativeReadTextFile(datasetsFilePath);

  return parseDatasetsFileContents(fileContents, project);
}

/** Shared sidecar parsing for standalone files and manifest-declared bundle data. */
export function parseDatasetsFileContents(fileContents: string, project: Project) {
  const datasets = deserializeDatasets(fileContents);
  const parsed = JSON.parse(fileContents) as { evaluationDatasets?: unknown };
  const evaluationDatasets = Array.isArray(parsed.evaluationDatasets)
    ? (parsed.evaluationDatasets as EvaluationDataset[])
    : [];
  return {
    datasets,
    evaluationDatasets: evaluationDatasets.flatMap((dataset) => {
      try {
        const validated = validateEvaluationDataset(dataset);
        return validated.projectId === undefined || validated.projectId === project.metadata.id ? [validated] : [];
      } catch {
        // Evaluation datasets are a legacy migration input. Ignore an invalid
        // entry rather than preventing the unrelated project data from loading.
        return [];
      }
    }),
  };
}
