import { atom } from 'jotai';
import { graphBuilderReasoningOptions } from '../features/graphBuilder/modelSelection.js';
import { isAiAssistModelSelectorValue, resolveAiAssistModelSettings } from '../utils/aiAssistModelSettings.js';
import {
  aiAssistCustomModelState,
  aiAssistCustomProviderBaseURLState,
  lastGraphBuilderModelState,
  selectedAssistModelState,
  type GraphBuilderModelSelection,
} from './ai.js';
import { flushHybridStorageGroup } from './storage.js';

// The open picker is a draft. Closing discards only its unsubmitted changes.
export const graphBuilderModelSelectionState = atom<GraphBuilderModelSelection>();

export const graphBuilderModelState = atom((get) => {
  const saved = get(lastGraphBuilderModelState);
  const preference =
    saved && isAiAssistModelSelectorValue(saved.model)
      ? saved
      : { model: get(selectedAssistModelState), reasoning: '' };
  const selection = get(graphBuilderModelSelectionState) ?? preference;
  const model = resolveAiAssistModelSettings({
    selectedModel: selection.model,
    customModel: get(aiAssistCustomModelState),
    customProviderBaseURL: get(aiAssistCustomProviderBaseURLState),
  });
  const options = graphBuilderReasoningOptions(model);
  const reasoning = options.find((option) => option.value === selection.reasoning) ?? options[0]!;
  const assistModel = reasoning.settings
    ? { ...model, reasoning: reasoning.settings, displayName: `${model.displayName} · ${reasoning.label}` }
    : model;
  return { preferredModel: preference.model, selectedModel: selection.model, options, reasoning, assistModel };
});

export const rememberGraphBuilderModelState = atom(null, (get, set) => {
  const { selectedModel, reasoning } = get(graphBuilderModelState);
  const saved = get(lastGraphBuilderModelState);
  if (saved?.model === selectedModel && saved.reasoning === reasoning.value) return;
  set(lastGraphBuilderModelState, { model: selectedModel, reasoning: reasoning.value });
  // Flush this discrete choice before a reload. Storage reports failures independently of generation.
  void flushHybridStorageGroup('ai').catch(() => undefined);
});

/** Advisory only; canonical authoring fingerprints remain the CAS authority. */
export const graphBuilderEditorRevisionState = atom(0);

/** One Graph Builder session may own a project draft in a window at a time. */
type ActiveGraphBuilderSessionOwner = {
  projectId: string;
  sessionId: string;
};

export const activeGraphBuilderSessionOwnerState = atom<ActiveGraphBuilderSessionOwner | undefined>(undefined);
