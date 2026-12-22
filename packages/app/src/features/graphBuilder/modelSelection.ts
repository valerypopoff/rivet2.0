import { openAIReasoningEffortOptions } from '@valerypopoff/rivet2-core';
import type { ResolvedAiAssistModelSettings } from '../../utils/aiAssistModelSettings.js';

export type ReasoningOption = {
  value: string;
  label: string;
  settings?: ResolvedAiAssistModelSettings['reasoning'];
};

const defaultOption: ReasoningOption = { value: '', label: 'Default' };
// Presets for providers that accept a thinking token budget instead of a level.
const levels = [
  { value: 'low', label: 'Low', tokens: 1024 },
  { value: 'medium', label: 'Medium', tokens: 4096 },
  { value: 'high', label: 'High', tokens: 8192 },
] as const;

export function graphBuilderReasoningOptions({
  provider,
  model,
}: Pick<ResolvedAiAssistModelSettings, 'provider' | 'model'>): ReasoningOption[] {
  // Catalog entries carry names, not reasoning capabilities. Avoid sending a
  // provider-specific setting to unrecognized models or custom endpoints.
  if (provider === 'openai') {
    const gpt = /^gpt-(\d+)(?:\.(\d+))?(?:-|$)/.exec(model);
    const version = Number(gpt?.[1] ?? 0);
    const minor = Number(gpt?.[2] ?? 0);
    const oSeries = /^o\d+(?:-|$)/.test(model) && !/^o1-(mini|preview)/.test(model);
    if (!oSeries && (version < 5 || model.includes('-chat'))) return [defaultOption];
    return openAIReasoningEffortOptions
      .filter(({ value }) => {
        if (!value) return true;
        if (/^gpt-5-pro(?:-|$)/.test(model)) return value === 'high';
        if (value === 'minimal') return version === 5 && minor === 0;
        if (value === 'none') return version > 5 || (version === 5 && minor >= 1);
        if (value === 'xhigh') return version > 5 || (version === 5 && minor >= 2);
        return true;
      })
      .map(({ value, label }) =>
        value ? { value, label, settings: { openAIReasoningEffort: value } } : defaultOption,
      );
  }
  if (provider === 'anthropic' && /^claude-(3-7-|(?:sonnet|opus|haiku)-[4-9])/.test(model)) {
    const adaptive = /^claude-(?:sonnet|opus|haiku)-(?:4-[6-9](?:-|$)|[5-9])/.test(model);
    return [
      defaultOption,
      ...levels.map(
        ({ value, label, tokens }): ReasoningOption => ({
          value,
          label,
          settings: adaptive
            ? { anthropicThinkingMode: 'adaptive', anthropicEffort: value }
            : { anthropicThinkingMode: 'enabled', anthropicThinkingBudget: tokens },
        }),
      ),
    ];
  }
  if (provider === 'google' && /^gemini-(2\.5|[3-9])/.test(model)) {
    return [
      defaultOption,
      ...levels
        .filter(({ value }) => value !== 'medium' || !model.startsWith('gemini-3-pro'))
        .map(({ value, label, tokens }) => ({
          value,
          label,
          settings: model.startsWith('gemini-2.5') ? { googleThinkingBudget: tokens } : { googleThinkingLevel: value },
        })),
    ];
  }
  return [defaultOption];
}
