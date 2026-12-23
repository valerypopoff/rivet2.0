import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveProcessSettings } from '@valerypopoff/rivet2-core';
import { graphBuilderReasoningOptions } from './modelSelection.js';
import { createGraphBuilderPolicyRunner, type GraphBuilderPolicyAssistModel } from './policyRunner.js';
import { loadPolicyProject, policyTurn } from './policyRunnerTestFixture.js';

const inputTokens = 12;
const outputTokens = 5;
const forbiddenHeaderName = 'x-rivet-policy-header-canary';
const forbiddenHeaderValue = 'RIVET_SYNTHETIC_HIDDEN_POLICY_HEADER';

type ProviderFixture = {
  provider: GraphBuilderPolicyAssistModel['provider'];
  model: string;
  reasoning?: string;
  credential: 'openAiApiKey' | 'anthropicApiKey' | 'googleApiKey' | 'customAiApiKey';
  authHeader: 'authorization' | 'x-api-key' | 'x-goog-api-key';
  expectedUrl: string;
  assertRequestBody(body: Record<string, unknown>): void;
  response(decisionText: string): unknown;
};

const fixtures: readonly ProviderFixture[] = [
  {
    provider: 'openai',
    model: 'graph-builder-openai-contract-model',
    credential: 'openAiApiKey',
    expectedUrl: 'https://api.openai.com/v1/responses',
    authHeader: 'authorization',
    assertRequestBody(body) {
      // An unrecognized model ID keeps this independent of the SDK's reasoning-model defaults.
      assert.equal('temperature' in body, false);
      assert.equal('reasoning' in body, false);
      assert.ok(JSON.stringify(body).includes('each {{name}} creates input port'));
      const text = body.text as { format?: { type?: unknown } } | undefined;
      assert.notEqual(text?.format?.type, 'json_schema');
    },
    response(decisionText) {
      return {
        id: 'resp_graph_builder_contract',
        created_at: 1_700_000_000,
        model: this.model,
        output: [
          {
            type: 'message',
            role: 'assistant',
            id: 'msg_graph_builder_contract',
            content: [
              {
                type: 'output_text',
                text: decisionText,
                annotations: [],
              },
            ],
          },
        ],
        usage: {
          input_tokens: inputTokens,
          output_tokens: outputTokens,
        },
      };
    },
  },
  {
    provider: 'anthropic',
    model: 'claude-sonnet-4-contract-test',
    reasoning: 'medium',
    credential: 'anthropicApiKey',
    expectedUrl: 'https://api.anthropic.com/v1/messages',
    authHeader: 'x-api-key',
    assertRequestBody(body) {
      const outputConfig = body.output_config as { format?: { type?: unknown } } | undefined;
      assert.notEqual(outputConfig?.format?.type, 'json_schema');
      assert.deepEqual(body.thinking, { type: 'enabled', budget_tokens: 4096 });
    },
    response(decisionText) {
      return {
        type: 'message',
        id: 'msg_graph_builder_contract',
        model: this.model,
        content: [{ type: 'text', text: decisionText }],
        stop_reason: 'end_turn',
        stop_sequence: null,
        usage: {
          input_tokens: inputTokens,
          output_tokens: outputTokens,
        },
      };
    },
  },
  {
    provider: 'google',
    model: 'gemini-2.5-flash-contract-test',
    reasoning: 'low',
    credential: 'googleApiKey',
    expectedUrl:
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-contract-test:generateContent',
    authHeader: 'x-goog-api-key',
    assertRequestBody(body) {
      const generationConfig = body.generationConfig as
        | { responseMimeType?: unknown; responseSchema?: unknown; thinkingConfig?: unknown }
        | undefined;
      assert.notEqual(generationConfig?.responseMimeType, 'application/json');
      assert.equal(generationConfig?.responseSchema, undefined);
      assert.deepEqual(generationConfig?.thinkingConfig, { thinkingBudget: 1024 });
    },
    response(decisionText) {
      return {
        candidates: [
          {
            content: {
              role: 'model',
              parts: [{ text: decisionText }],
            },
            finishReason: 'STOP',
          },
        ],
        usageMetadata: {
          promptTokenCount: inputTokens,
          candidatesTokenCount: outputTokens,
          totalTokenCount: inputTokens + outputTokens,
        },
      };
    },
  },
  {
    provider: 'custom',
    model: 'graph-builder-custom-contract-model',
    credential: 'customAiApiKey',
    expectedUrl: 'https://custom-policy.example.test/v1/chat/completions',
    authHeader: 'authorization',
    assertRequestBody(body) {
      assert.equal('response_format' in body, false);
      assert.equal('reasoning_effort' in body, false);
    },
    response(decisionText) {
      return {
        id: 'chatcmpl_graph_builder_contract',
        created: 1_700_000_000,
        model: this.model,
        choices: [
          {
            message: {
              role: 'assistant',
              content: decisionText,
            },
            finish_reason: 'stop',
          },
        ],
        usage: {
          prompt_tokens: inputTokens,
          completion_tokens: outputTokens,
          total_tokens: inputTokens + outputTokens,
        },
      };
    },
  },
];

test('each provider round-trips the text policy with isolated credentials and reported usage', async (t) => {
  for (const fixture of fixtures) {
    await t.test(fixture.provider, async (t) => {
      const { provider, model, authHeader } = fixture;
      const secret = 'RIVET_SYNTHETIC_' + provider + '_POLICY_KEY';
      const decision = { type: 'ready', summary: provider + ' ready' };
      const turn = policyTurn('Return a ready decision through the ' + provider + ' wire protocol.');
      const send = t.mock.method(globalThis, 'fetch', async () =>
        Response.json(fixture.response(JSON.stringify(decision))),
      );

      const result = await createGraphBuilderPolicyRunner({ loadPolicyProject }).execute(turn, {
        assistModel: {
          provider,
          model,
          displayName: provider,
          reasoning: graphBuilderReasoningOptions({ provider, model }).find(
            (option) => option.value === (fixture.reasoning ?? ''),
          )!.settings,
          customProviderBaseURL: provider === 'custom' ? 'https://custom-policy.example.test/v1' : undefined,
        },
        runtimeSettings: resolveProcessSettings({
          [fixture.credential]: secret,
          chatNodeHeaders: { [forbiddenHeaderName]: forbiddenHeaderValue },
        }),
        abortSignal: new AbortController().signal,
      });

      assert.equal(send.mock.callCount(), 1);
      const [input, init] = send.mock.calls[0]!.arguments;
      assert.ok(input);
      const request = new Request(input, init);
      assert.equal(request.method, 'POST');
      assert.equal(request.url, fixture.expectedUrl);
      assert.equal(request.headers.get(authHeader), authHeader === 'authorization' ? 'Bearer ' + secret : secret);
      assert.equal(request.headers.has(forbiddenHeaderName), false);
      const text = await request.text();
      assert.ok(text.includes(turn.userRequest));
      assert.ok(!text.includes(secret));
      assert.doesNotMatch(text, /graph_builder_decision/);
      const body = JSON.parse(text);
      if (provider !== 'google') assert.equal(body.model, model);
      fixture.assertRequestBody(body);
      assert.deepEqual(result.decision, decision);
      assert.deepEqual(result.usage, { inputTokens, outputTokens, completeness: 'partial' });
      assert.ok(!JSON.stringify(result).includes(secret));
    });
  }
});
