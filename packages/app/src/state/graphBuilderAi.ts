import { atom } from 'jotai';
import { graphBuilderReasoningOptions } from '../features/graphBuilder/modelSelection.js';
import { resolveAiAssistModelSettings, type AiAssistModelSelectorValue } from '../utils/aiAssistModelSettings.js';
import { aiAssistCustomModelState, aiAssistCustomProviderBaseURLState, selectedAssistModelState } from './ai.js';

// Only the open builder overrides Settings → LLM. The picker, startup,
// revalidation and Apply must all see the same resolved configuration.
export const graphBuilderModelSelectionState = atom<{ model: AiAssistModelSelectorValue; reasoning: string }>();

export const graphBuilderModelState = atom((get) => {
  const selection = get(graphBuilderModelSelectionState);
  const selectedModel = selection?.model ?? get(selectedAssistModelState);
  const model = resolveAiAssistModelSettings({
    selectedModel,
    customModel: get(aiAssistCustomModelState),
    customProviderBaseURL: get(aiAssistCustomProviderBaseURLState),
  });
  const options = graphBuilderReasoningOptions(model);
  const reasoning = options.find((option) => option.value === selection?.reasoning) ?? options[0]!;
  const assistModel = reasoning.settings
    ? { ...model, reasoning: reasoning.settings, displayName: `${model.displayName} · ${reasoning.label}` }
    : model;
  return { selectedModel, options, reasoning, assistModel };
});

/** Advisory only; canonical authoring fingerprints remain the CAS authority. */
export const graphBuilderEditorRevisionState = atom(0);

/** One Graph Builder session may own a project draft in a window at a time. */
type ActiveGraphBuilderSessionOwner = {
  projectId: string;
  sessionId: string;
};

export const activeGraphBuilderSessionOwnerState = atom<ActiveGraphBuilderSessionOwner | undefined>(undefined);
