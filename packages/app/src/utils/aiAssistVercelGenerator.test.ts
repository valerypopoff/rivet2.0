import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { deserializeProject, type Inputs, type Outputs, type PortId } from '@valerypopoff/rivet2-core';
import {
  keepFirstCodeGeneratorToolCall,
  createAiAssistVercelGeneratorChatNodeDefinition,
  normalizeAiAssistGeneratorResponseForTaggedHelper,
} from './aiAssistVercelGenerator.js';

function createTaggedPromptInputs(message: string): Inputs {
  return {
    ['prompt' as PortId]: {
      type: 'chat-message',
      value: {
        type: 'user',
        message,
      },
    },
  };
}

test('the bundled Code generator uses the Vercel adapter and its exact runtime ports', () => {
  // test-style: fixture-read: checks the serialized Code generator shipped with the app.
  const url = new URL('../../graphs/code-node-generator.rivet-project', import.meta.url);
  const [project] = deserializeProject(readFileSync(url, 'utf8'));
  const nodes = Object.values(project.graphs).flatMap((graph) => graph.nodes);
  const definition = createAiAssistVercelGeneratorChatNodeDefinition({
    displayName: 'GPT-5',
    generatorBranch: 'openai',
    model: 'gpt-5',
    provider: 'openai',
  });
  const node = definition.impl.create();
  const adapterNodes = nodes.filter((n) => n.type === node.type);

  assert.equal(
    nodes.some((node) => node.type === 'chat' || node.type === 'chatAnthropic'),
    false,
  );
  assert.deepEqual(
    adapterNodes.map((node) => (node.data as Record<string, unknown>).aiAssistGeneratorChatBranch).sort(),
    ['anthropic', 'openaiCompatible'],
  );
  assert.equal(
    adapterNodes.some((node) => 'aiAssistGeneratorChatSourceType' in (node.data as Record<string, unknown>)),
    false,
  );

  const impl = new definition.impl(node, undefined);
  assert.deepEqual(
    impl.getInputDefinitions([], {}, project, {}).map((input) => input.id),
    ['systemPrompt', 'system', 'model', 'maxTokens', 'stop', 'prompt', 'functions', 'tools'],
  );
  assert.deepEqual(
    impl.getOutputDefinitions([], {}, project, {}).map((output) => output.id),
    ['response', 'function-calls', 'all-messages'],
  );
});

test('AI assist generator adapter preserves the Code node generator one-tool-call loop contract', () => {
  const outputs: Outputs = {
    ['function-calls' as PortId]: {
      type: 'object[]',
      value: [
        { name: 'updateUser', arguments: { message: 'Working' }, id: 'call-1' },
        { name: 'plan', arguments: { plan: 'Next' }, id: 'call-2' },
      ],
    },
    ['all-messages' as PortId]: {
      type: 'chat-message[]',
      value: [
        {
          type: 'assistant',
          message: '',
          function_call: undefined,
          function_calls: [
            { name: 'updateUser', arguments: '{"message":"Working"}', id: 'call-1' },
            { name: 'plan', arguments: '{"plan":"Next"}', id: 'call-2' },
          ],
        },
      ],
    },
  };

  keepFirstCodeGeneratorToolCall(outputs);

  assert.deepEqual(outputs['function-calls' as PortId], {
    type: 'object[]',
    value: [{ name: 'updateUser', arguments: { message: 'Working' }, id: 'call-1' }],
  });
  assert.deepEqual(outputs['all-messages' as PortId], {
    type: 'chat-message[]',
    value: [
      {
        type: 'assistant',
        message: '',
        function_call: { name: 'updateUser', arguments: '{"message":"Working"}', id: 'call-1' },
        function_calls: [{ name: 'updateUser', arguments: '{"message":"Working"}', id: 'call-1' }],
      },
    ],
  });
});

test('AI assist generator wraps plain text for tagged response helper graphs', () => {
  assert.equal(
    normalizeAiAssistGeneratorResponseForTaggedHelper(
      'Generated text',
      createTaggedPromptInputs('Return the result inside <answer> tags. Close with </answer>.'),
    ),
    '<answer>Generated text</answer>',
  );
  assert.equal(
    normalizeAiAssistGeneratorResponseForTaggedHelper(
      'Prompt instructions',
      createTaggedPromptInputs('Write the prompt inside <Instructions> tags and close with </Instructions>.'),
    ),
    '<Instructions>Prompt instructions</Instructions>',
  );
});

test('AI assist generator leaves already-tagged or untagged-contract responses alone', () => {
  assert.equal(
    normalizeAiAssistGeneratorResponseForTaggedHelper(
      '<answer>Already wrapped</answer>',
      createTaggedPromptInputs('Return the result inside <answer> tags. Close with </answer>.'),
    ),
    '<answer>Already wrapped</answer>',
  );
  assert.equal(
    normalizeAiAssistGeneratorResponseForTaggedHelper(
      'Plain response',
      createTaggedPromptInputs('Return a plain response.'),
    ),
    'Plain response',
  );
});
