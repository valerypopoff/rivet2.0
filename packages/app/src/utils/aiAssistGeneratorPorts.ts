import type { NodeInputDefinition, NodeOutputDefinition, PortId } from '@valerypopoff/rivet2-core';

// The private Code generator and the workflow editor share the port contract.
// Construct fresh definitions so callers cannot change a subsequent validation.
export const AI_ASSIST_GENERATOR_CHAT_NODE_TYPE = 'aiAssistGeneratorChatV2';
export type AiAssistGeneratorChatBranch = 'openaiCompatible' | 'anthropic';

export const RESPONSE_PORT_ID = 'response' as PortId;
export const FUNCTION_CALLS_PORT_ID = 'function-calls' as PortId;
export const ALL_MESSAGES_PORT_ID = 'all-messages' as PortId;

export function generatorChatInputs(): NodeInputDefinition[] {
  return [
    { id: 'systemPrompt' as PortId, title: 'System Prompt', dataType: 'string', required: false, coerced: true },
    { id: 'system' as PortId, title: 'System Prompt', dataType: 'string', required: false, coerced: true },
    { id: 'model' as PortId, title: 'Model', dataType: 'string', required: false },
    { id: 'maxTokens' as PortId, title: 'Max Tokens', dataType: 'number', required: false },
    { id: 'stop' as PortId, title: 'Stop', dataType: 'string', required: false },
    {
      id: 'prompt' as PortId,
      title: 'Prompt',
      dataType: ['chat-message', 'chat-message[]'],
      coerced: true,
    },
    {
      id: 'functions' as PortId,
      title: 'Functions',
      dataType: ['gpt-function', 'gpt-function[]'],
      coerced: false,
    },
    {
      id: 'tools' as PortId,
      title: 'Tools',
      dataType: ['gpt-function', 'gpt-function[]'],
      coerced: false,
    },
  ];
}

export function generatorChatOutputs(): NodeOutputDefinition[] {
  return [
    { id: RESPONSE_PORT_ID, title: 'Response', dataType: 'string' },
    { id: FUNCTION_CALLS_PORT_ID, title: 'Function Calls', dataType: 'object[]' },
    { id: ALL_MESSAGES_PORT_ID, title: 'All Messages', dataType: 'chat-message[]' },
  ];
}
