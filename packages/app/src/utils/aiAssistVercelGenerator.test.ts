import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  deserializeProject,
  type GraphId,
  type Inputs,
  type NodeId,
  type Outputs,
  type PortId,
  type Project,
  type ProjectId,
} from '@valerypopoff/rivet2-core';
import {
  keepFirstCodeGeneratorToolCall,
  createAiAssistVercelGeneratorChatNodeDefinition,
  normalizeAiAssistGeneratorResponseForTaggedHelper,
} from './aiAssistVercelGenerator.js';

function createProject(): Project {
  return {
    metadata: {
      id: 'project' as ProjectId,
      title: 'Project',
      description: '',
    },
    graphs: {
      ['graph' as GraphId]: {
        metadata: {
          id: 'graph' as GraphId,
          name: 'Graph',
        },
        nodes: [
          {
            id: 'text' as NodeId,
            type: 'text',
            title: 'Text',
            visualData: { x: 0, y: 0 },
            data: { text: 'hello' },
          },
        ],
        connections: [],
      },
    },
  };
}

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

// test-style: fixture-read: parses checked-in serialized generator projects, not implementation source.
function readBundledGraph(name: string): Project {
  const projectText = readFileSync(fileURLToPath(new URL(`../../graphs/${name}`, import.meta.url)), 'utf8');
  const [project] = deserializeProject(projectText);
  return project;
}

test('bundled AI assist generator graphs store Vercel adapter nodes directly', () => {
  const project = readBundledGraph('code-node-generator.rivet-project');
  const nodes = Object.values(project.graphs).flatMap((graph) => graph.nodes);
  const adapterNodes = nodes.filter((node) => node.type === 'aiAssistGeneratorChatV2');

  assert.equal(
    nodes.some((node) => node.type === 'chat' || node.type === 'chatAnthropic'),
    false,
  );
  assert.equal(adapterNodes.length, 2);
  assert.deepEqual(
    adapterNodes.map((node) => (node.data as Record<string, unknown>).aiAssistGeneratorChatBranch).sort(),
    ['anthropic', 'openaiCompatible'],
  );
  assert.equal(
    adapterNodes.some((node) => 'aiAssistGeneratorChatSourceType' in (node.data as Record<string, unknown>)),
    false,
  );
});

test('AI assist generator Vercel adapter preserves the Code node generator port contract', () => {
  const definition = createAiAssistVercelGeneratorChatNodeDefinition({
    displayName: 'GPT-5',
    generatorBranch: 'openai',
    model: 'gpt-5',
    provider: 'openai',
  });
  const node = definition.impl.create();
  const impl = new definition.impl(node, undefined);

  const inputIds = impl.getInputDefinitions([], {}, createProject(), {}).map((input) => input.id);
  const outputIds = impl.getOutputDefinitions([], {}, createProject(), {}).map((output) => output.id);

  assert.deepEqual(
    inputIds.filter((id) => ['prompt', 'systemPrompt', 'system', 'model', 'functions', 'tools'].includes(id)),
    ['systemPrompt', 'system', 'model', 'prompt', 'functions', 'tools'],
  );
  assert.equal(
    inputIds.some((id) => ['temperature', 'top_p', 'useTopP'].includes(id)),
    false,
  );
  assert.deepEqual(outputIds, ['response', 'function-calls', 'all-messages']);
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
