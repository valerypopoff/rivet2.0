import type { ChatV2Provider, ChatV2ProviderOptions } from './chatV2Types.js';
import { getCustomProviderApiContract, type CustomProviderApi } from './customProviderApi.js';
import { getChatV2ProviderCapabilities } from './chatV2ProviderRegistry.js';

export const LLM_CHAT_V2_PARALLEL_TOOL_CALLS_HELPER_MESSAGE =
  'Allows the model to request multiple tool calls in one round.';

export function supportsLLMChatV2ParallelToolCalls(provider: ChatV2Provider): boolean {
  return getChatV2ProviderCapabilities(provider).parallelToolCalls;
}

function mergeProviderOptions(
  providerOptions: ChatV2ProviderOptions | undefined,
  provider: ChatV2Provider,
  options: Record<string, unknown>,
): ChatV2ProviderOptions {
  return {
    ...providerOptions,
    [provider]: {
      ...(providerOptions?.[provider] ?? {}),
      ...options,
    },
  } as ChatV2ProviderOptions;
}

export function applyLLMChatV2ParallelToolCallProviderOptions(params: {
  provider: ChatV2Provider;
  useToolCalling: boolean | undefined;
  hasTools?: boolean | undefined;
  parallelToolCalls: boolean | undefined;
  customProviderApi?: CustomProviderApi | undefined;
  providerOptions: ChatV2ProviderOptions | undefined;
}): ChatV2ProviderOptions | undefined {
  const { provider, useToolCalling, hasTools = true, parallelToolCalls, providerOptions } = params;

  if (!useToolCalling) {
    return providerOptions;
  }

  switch (provider) {
    case 'openrouter':
      // OpenRouter runs with provider.require_parameters=true, and many routed
      // endpoints do not declare parallel_tool_calls in supported_parameters.
      // Only send it when tools are actually attached and parallel tool calls
      // are explicitly enabled.
      return hasTools && parallelToolCalls
        ? mergeProviderOptions(providerOptions, provider, { parallel_tool_calls: true })
        : providerOptions;
    case 'openai':
      return mergeProviderOptions(providerOptions, provider, {
        parallelToolCalls: !!parallelToolCalls,
      });

    case 'anthropic':
      return mergeProviderOptions(providerOptions, provider, {
        disableParallelToolUse: !parallelToolCalls,
      });

    case 'custom':
      if (getCustomProviderApiContract(params.customProviderApi).parallelToolCalls === 'openai-option') {
        return mergeProviderOptions(providerOptions, 'openai', {
          parallelToolCalls: !!parallelToolCalls,
        });
      }

      // OpenAI-compatible endpoints vary widely. Do not send an unsupported
      // field to existing/default Custom-provider graphs unless the user
      // explicitly opts in to requesting parallel calls.
      return parallelToolCalls
        ? mergeProviderOptions(providerOptions, provider, { parallel_tool_calls: true })
        : providerOptions;

    case 'google':
      return providerOptions;
  }
}
