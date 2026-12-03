import { extractInterpolationVariables, type Inputs } from '@valerypopoff/rivet2-core';
import type { DataRefReader } from '../../providers/ProvidersContext.js';
import type { NodeRunDataWithRefs } from '../../state/dataFlow.js';
import { tryRestoreStoredInputsOrOutputs } from '../../utils/executionDataStorage.js';
import type { OutputRenderMode } from '../RenderDataValue.js';

export function hasDisplayableInterpolationInputs(
  source: string,
  options: {
    reservedInputNames?: ReadonlySet<string>;
  } = {},
): boolean {
  return extractInterpolationVariables(source).some((inputName) => !options.reservedInputNames?.has(inputName));
}

export function shouldShowStructuredOutputDetails(renderMode: OutputRenderMode): boolean {
  return renderMode !== 'compact';
}

/** A captured empty map is meaningful. A missing map or expired input reference cannot reconstruct source. */
export function parseWithRecordedInputs(
  inputData: NodeRunDataWithRefs['inputData'],
  refs: DataRefReader,
  parse: (inputs: Inputs) => string,
): string | null {
  const inputs = tryRestoreStoredInputsOrOutputs(inputData, refs);
  return inputs ? parse(inputs) : null;
}
