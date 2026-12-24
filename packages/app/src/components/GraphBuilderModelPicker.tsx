import { PortalSelect as Select } from './PortalSelect.js';
import { css } from '@emotion/react';
import { useAtomValue, useSetAtom } from 'jotai';
import { useMemo } from 'react';
import type { ReasoningOption } from '../features/graphBuilder/modelSelection.js';
import { aiAssistCustomModelState, selectedAssistModelState } from '../state/ai.js';
import { graphBuilderModelSelectionState, graphBuilderModelState } from '../state/graphBuilderAi.js';
import {
  aiAssistProviderOptions,
  createAiAssistModelOptions,
  getAiAssistModelOptionsForProvider,
  includeCurrentAiAssistModelOption,
  type AiAssistModelOption,
} from '../utils/aiAssistModelSettings.js';
import { chatV2ModelCatalogService } from '../utils/chatV2ModelCatalogService.js';

const styles = css`
  display: grid;
  grid-template-columns: minmax(0, 1fr) max(112px, 32%);
  gap: 10px;
  min-width: 0;
  .field {
    min-width: 0;
  }
  .field > span {
    display: block;
    font-size: var(--ui-font-size-sm);
    font-weight: 600;
    margin-bottom: 5px;
  }
`;

export function GraphBuilderModelPicker() {
  const { preferredModel, selectedModel, reasoning, options } = useAtomValue(graphBuilderModelState);
  const select = useSetAtom(graphBuilderModelSelectionState);
  const savedModel = useAtomValue(selectedAssistModelState);
  const customModel = useAtomValue(aiAssistCustomModelState).trim();
  // Reuse the catalogs refreshed in Settings. Opening the dialog never fetches models.
  const groups = useMemo(
    () =>
      aiAssistProviderOptions.map(({ label, value: provider }) => {
        if (provider === 'custom') {
          return { label, options: [{ value: provider, label: customModel || label }] };
        }
        const catalog = chatV2ModelCatalogService.getSnapshot('ai-assist:' + provider).options;
        const models = catalog
          ? createAiAssistModelOptions(provider, catalog)
          : getAiAssistModelOptionsForProvider(provider);
        const withDefault = includeCurrentAiAssistModelOption(models, savedModel, provider);
        return { label, options: includeCurrentAiAssistModelOption(withDefault, preferredModel, provider) };
      }),
    [customModel, savedModel, preferredModel],
  );
  const current = groups.flatMap((group) => group.options).find((option) => option.value === selectedModel);
  const fixed = options.length === 1;
  return (
    <div css={styles}>
      <div className="field" title={current?.label}>
        <span>Model</span>
        <Select<AiAssistModelOption>
          aria-label="Model"
          options={groups}
          value={current}
          isSearchable
          menuPlacement="auto"
          maxMenuHeight={240}
          onChange={(next) => {
            if (next && next.value !== selectedModel) select({ model: next.value, reasoning: '' });
          }}
        />
      </div>
      <div className="field" title={fixed ? 'Rivet uses the provider default for this model.' : undefined}>
        <span>Reasoning</span>
        <Select<ReasoningOption>
          aria-label="Reasoning"
          options={options}
          value={reasoning}
          isSearchable={false}
          isDisabled={fixed}
          menuPlacement="auto"
          maxMenuHeight={220}
          onChange={(next) => {
            if (next) select({ model: selectedModel, reasoning: next.value });
          }}
        />
      </div>
    </div>
  );
}
