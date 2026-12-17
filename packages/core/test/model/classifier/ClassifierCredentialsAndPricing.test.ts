import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import {
  ClassifierEvaluateNodeImpl,
  ClassifierProfileNodeImpl,
  type InternalProcessContext,
} from '../../../src/index.js';
import { resolveClassifierApiKey } from '../../../src/model/classifier/credentials.js';
import {
  calculateClassifierUsageCost,
  classifierProviders,
  getClassifierProvider,
} from '../../../src/model/classifier/providers.js';
import { buildClassifierProfile, jevResponseModel } from '../Classifier.testUtils.js';

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
});

void test('Classifier settings is strict and provider-scoped while Automatic preserves credential precedence', () => {
  for (const provider of classifierProviders) {
    const providerId = provider.id;
    const context = {
      settings: {
        [provider.credentialNames.programmaticName]: 'general',
        openAiKey: 'legacy-general',
        pluginEnv: { [provider.credentialNames.environmentVariableName]: 'environment' },
        pluginSettings: { typesafe: { typesafeApiKey: 'legacy-plugin' } },
        classifierProviders: {
          [providerId]: { apiKey: '  classifier-specific  ' },
          other: { apiKey: 'other-provider' },
        },
      },
    } as Pick<InternalProcessContext, 'settings'>;
    const args = { providerId, defaults: provider.credentialNames, context, inputs: {} };
    assert.equal(resolveClassifierApiKey(args), 'general');
    assert.equal(resolveClassifierApiKey({ ...args, apiKeySource: 'configured' }), 'general');
    assert.equal(resolveClassifierApiKey({ ...args, apiKeySource: 'classifier-settings' }), 'classifier-specific');
    assert.equal(
      resolveClassifierApiKey({
        ...args,
        apiKeySource: 'input',
        inputs: { apiKey: { type: 'string', value: 'port' } },
      }),
      'port',
    );
    context.settings.classifierProviders![providerId]!.apiKey = ' ';
    assert.throws(
      () => resolveClassifierApiKey({ ...args, apiKeySource: 'classifier-settings' }),
      /No automatic fallback/,
    );
    assert.equal(resolveClassifierApiKey(args), 'general');
    assert.throws(
      () => resolveClassifierApiKey({ ...args, apiKeySource: 'invalid' as any }),
      /Unknown Decision AI API key source/,
    );
  }
});

void test('Pricing recognizes exact aliases, rejects unverified model pairs and applies Decisions long-context rates', () => {
  const usage = { input_tokens: 1_000_000, output_tokens: 999 };
  const cost = (provider: string, requestedModel: string, responseModel: string, input_tokens = usage.input_tokens) =>
    calculateClassifierUsageCost(
      getClassifierProvider(provider),
      { ...usage, input_tokens },
      { requestedModel, responseModel },
    );
  const jevVersions = ['jev-1.13.0', 'jev-1.14.0', 'jev-1.16.0'];
  for (const requested of ['jev-latest', 'jev-preview', ...jevVersions]) {
    for (const returned of jevVersions) assert.equal(cost('jev', requested, returned), 0.042);
    assert.equal(cost('jev', requested, 'jev-1.16.0-custom'), undefined);
  }
  assert.equal(cost('jev', 'jev-1.16.0-custom', 'jev-1.16.0'), undefined);
  assert.equal(cost('liquid', 'd1', 'd1'), 0.02);
  assert.equal(cost('liquid', 'd1.3-ultra', 'd1.3-ultra'), 0.042);
  for (const [requested, returned] of [
    ['d1:free', 'd1:free'],
    ['unpriced-model', 'd1'],
    ['d1', 'unpriced-model'],
    ['d1', 'd1:free'],
    ['d1.1', 'd1.1'],
    ['d1', 'd1.1'],
    ['d1', 'd1.3-ultra'],
    ['d1.3-ultra', 'd1'],
    ['d1.1', 'd1'],
    ['d1.3-ultra', 'd1.3-ultra-future'],
  ] as const)
    assert.equal(cost('liquid', requested, returned), undefined, requested + ' -> ' + returned);
  assert.equal(cost('openai', 'gpt-6-luna', 'gpt-6-luna', 272_000), 0.0272);
  assert.equal(cost('openai', 'gpt-6-luna', 'gpt-6-luna', 272_001), 0.0544002);
  assert.equal(cost('openai', 'gpt-6-luna', 'gpt-6-luna'), 0.2);
  assert.equal(calculateClassifierUsageCost(getClassifierProvider('liquid'), usage), undefined);
});

const jevContext = {
  executor: 'nodejs',
  signal: new AbortController().signal,
  settings: { classifierProviders: { jev: { apiKey: 'fixture' } } },
} as InternalProcessContext;
const question1 = { type: 'object' as const, value: { questionId: 'q', type: 'noul', instructions: 'Check' } };

void test('A blank Model input cannot silently fall back to a saved Jev model', async () => {
  globalThis.fetch = async () => assert.fail('Blank model reached HTTP');
  const inputs = { model: { type: 'string' as const, value: '  \n' }, question1 };
  for (const node of [ClassifierEvaluateNodeImpl.create(), ClassifierProfileNodeImpl.create()]) {
    node.data.useModelInput = true;
    node.data.model = 'jev-1.16.0';
    const impl =
      node.type === 'classifierProfile' ? new ClassifierProfileNodeImpl(node) : new ClassifierEvaluateNodeImpl(node);
    await assert.rejects(impl.process(inputs, { ...jevContext, node }), /model is required/);
  }
});

void test('Jev pins and aliases use standard rates in inline and profile modes, independent of Usage details', async () => {
  const body = {
    answers: { q: { type: 'noul', noul: 0.8 } },
    usage: { input_tokens: 1_000_000, output_tokens: 999 },
  };
  for (const configurationMode of ['inline', 'profile'] as const)
    for (const model of ['jev-1.16.0', 'jev-preview', 'jev-1.14.0', 'jev-latest'])
      for (const outputUsage of [false, true]) {
        let calls = 0;
        globalThis.fetch = async (_url, init) => {
          calls++;
          assert.equal(JSON.parse(String(init?.body)).model, model);
          return Response.json({ ...body, model: jevResponseModel(model) });
        };
        const node = ClassifierEvaluateNodeImpl.create();
        node.data.configurationMode = configurationMode;
        node.data.outputUsage = outputUsage;
        if (configurationMode === 'inline') node.data.model = model;
        const classifierProfile =
          configurationMode === 'profile' ? await buildClassifierProfile(jevContext, { model }) : undefined;
        const outputs = await new ClassifierEvaluateNodeImpl(node).process(
          { question1, classifierProfile },
          jevContext,
        );
        assert.equal(calls, 1);
        assert.deepEqual(outputs.cost, { type: 'number', value: 0.042 });
        assert.deepEqual(outputs.answers?.value, body.answers);
        assert.deepEqual(outputs.usage?.value, outputUsage ? { ...body.usage, totalCost: 0.042 } : body.usage);
      }
});

void test('OpenAI Decisions prices cache subsets and uses total input tokens for the context threshold', () => {
  const provider = getClassifierProvider('openai');
  const models = { requestedModel: 'gpt-6-luna', responseModel: 'gpt-6-luna' };
  for (const input_tokens of [0, 1, 271_999, 272_000, 272_001, 1_000_000]) {
    const usage = {
      input_tokens,
      output_tokens: 9_999,
      total_tokens: 2_000_000,
      input_tokens_details: {
        cached_tokens: Math.floor(input_tokens / 2),
        cache_write_tokens: input_tokens - Math.floor(input_tokens / 2),
      },
    };
    const expected =
      ((Math.floor(input_tokens / 2) * 0.01 + (input_tokens - Math.floor(input_tokens / 2)) * 0.125) *
        (input_tokens > 272_000 ? 2 : 1)) /
      1_000_000;
    assert.equal(calculateClassifierUsageCost(provider, usage, models), expected);
    assert.equal(
      calculateClassifierUsageCost(provider, { input_tokens, output_tokens: 0 }, models),
      (input_tokens * (input_tokens > 272_000 ? 0.2 : 0.1)) / 1_000_000,
      'legacy receipts without cache details retain aggregate input pricing',
    );
  }
});

void test('All providers preserve raw multi-question usage and price it only when sufficient', async () => {
  // Header-only fixture: include Jev's documented minimum dimensions.
  const imageBytes = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==',
    'base64',
  );
  imageBytes.writeUInt32BE(280, 16);
  imageBytes.writeUInt32BE(280, 20);
  const image = `data:image/png;base64,${imageBytes.toString('base64')}`;
  const questions = ['first', 'second'].map((questionId) => ({
    questionId,
    type: 'noul',
    instructions: 'Evaluate the shared evidence',
  }));
  for (const [providerId, inputRate] of [
    ['jev', 0.042],
    ['liquid', 0.02],
    ['openai', 0.1],
    ['openrouter', 0.042],
    ['perplexity', 0.02],
    ['subq', 0.04],
  ] as const) {
    for (const outputUsage of [false, true]) {
      const provider = getClassifierProvider(providerId);
      // Billed input is supplied by the provider, including image work for both
      // questions where supported. Do not estimate it from bytes or add it again.
      const usage = {
        input_tokens: 3_200,
        output_tokens: 20,
        total_tokens: 3_220,
        input_tokens_details: { cached_tokens: 100, cache_write_tokens: 200 },
      };
      const responseBody = {
        model: providerId === 'jev' ? 'jev-1.13.0' : provider.defaultModel,
        answers:
          providerId === 'openai'
            ? questions.map(({ questionId }) => ({ name: questionId, type: 'predicate', probability: 0.8 }))
            : Object.fromEntries(questions.map(({ questionId }) => [questionId, { type: 'noul', noul: 0.8 }])),
        usage,
      };
      let calls = 0;
      let sent: any;
      globalThis.fetch = async (_url, init) => {
        calls++;
        sent = JSON.parse(String(init?.body));
        return Response.json(responseBody);
      };
      const node = ClassifierEvaluateNodeImpl.create();
      node.data = { ...node.data, provider: providerId, outputUsage, outputResponseBody: true };
      const outputs = await new ClassifierEvaluateNodeImpl(node).process(
        {
          state: {
            type: 'chat-message[]',
            value: [
              {
                type: 'user',
                message: provider.supportsImages?.(provider.defaultModel) ? ['Caption', image] : ['Seven', 'Three'],
              },
            ],
          },
          question1: { type: 'object[]', value: questions },
        },
        {
          executor: 'nodejs',
          signal: new AbortController().signal,
          settings: { classifierProviders: { [providerId]: { apiKey: 'fixture' } } },
        } as InternalProcessContext,
      );
      const expected =
        providerId === 'subq'
          ? undefined // Snap 1.3 bills text and images differently; this receipt has no breakdown.
          : providerId === 'openai'
            ? (2_900 * inputRate + 100 * 0.01 + 200 * 0.125) / 1_000_000
            : (3_200 * inputRate) / 1_000_000;
      assert.equal(calls, 1);
      assert.equal(Object.keys(sent.questions).length, 2);
      if (providerId === 'liquid') assert.deepEqual(sent.images, [image]);
      if (providerId === 'openai') assert.equal(sent.input[0].content[1].type, 'input_image');
      if (providerId === 'perplexity')
        assert.deepEqual(sent.state, ['Caption', '\n', { type: 'image_url', image_url: { url: image } }]);
      if (providerId === 'subq')
        assert.deepEqual(sent.images, [{ mediaType: 'image/png', base64: image.split(',')[1] }]);
      assert.deepEqual(
        outputs.cost,
        expected === undefined
          ? { type: 'control-flow-excluded', value: undefined }
          : { type: 'number', value: expected },
      );
      assert.deepEqual(
        outputs.usage!.value,
        outputUsage && expected !== undefined ? { ...usage, totalCost: expected } : usage,
      );
      assert.deepEqual(outputs.responseBody!.value, responseBody);
      assert.equal(Object.hasOwn(usage, 'totalCost'), false);
    }
  }
});

void test('Strict saved credentials reject inherited fields and accessors without reading them', () => {
  const provider = getClassifierProvider('liquid');
  let reads = 0;
  const accessor = (key: string) =>
    Object.defineProperty({}, key, {
      get: () => {
        reads++;
        return 'not-a-saved-key';
      },
    });
  for (const settings of [
    Object.create({ classifierProviders: { liquid: { apiKey: 'inherited' } } }),
    { classifierProviders: Object.create({ liquid: { apiKey: 'inherited' } }) },
    { classifierProviders: { liquid: Object.create({ apiKey: 'inherited' }) } },
    accessor('classifierProviders'),
    { classifierProviders: accessor('liquid') },
    { classifierProviders: { liquid: accessor('apiKey') } },
  ]) {
    assert.throws(
      () =>
        resolveClassifierApiKey({
          apiKeySource: 'classifier-settings',
          providerId: provider.id,
          defaults: provider.credentialNames,
          context: { settings },
          inputs: {},
        }),
      /own data properties/,
    );
  }
  assert.equal(reads, 0);
  const keys = Object.assign(Object.create(null), { liquid: { apiKey: 'saved' } });
  assert.equal(
    resolveClassifierApiKey({
      apiKeySource: 'classifier-settings',
      providerId: provider.id,
      defaults: provider.credentialNames,
      context: { settings: { classifierProviders: keys } },
      inputs: {},
    }),
    'saved',
  );
});

void test('Invalid model-pricing metadata never produces a cost, even below an invalid tier threshold', () => {
  const models = { requestedModel: 'test-model', responseModel: 'test-model', hasImageInput: false };
  for (const input_tokens of [0, 1, 1_000_000]) {
    for (const aboveInputTokens of [NaN, Infinity, -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
      assert.equal(
        calculateClassifierUsageCost(
          {
            modelPricing: [
              {
                models: ['test-model'],
                pricing: {
                  inputPerMillionTokens: 1,
                  outputPerMillionTokens: 0,
                  longContext: { aboveInputTokens, inputPerMillionTokens: 2, outputPerMillionTokens: 0 },
                },
              },
            ],
          },
          { input_tokens, output_tokens: 0 },
          models,
        ),
        undefined,
      );
    }
  }
  for (const invalidRate of [NaN, Infinity, -1]) {
    assert.equal(
      calculateClassifierUsageCost(
        {
          modelPricing: [
            {
              models: ['test-model'],
              pricing: {
                inputPerMillionTokens: 1,
                outputPerMillionTokens: 0,
                imageInputPerMillionTokens: invalidRate,
              },
            },
          ],
        },
        { input_tokens: 1, output_tokens: 0 },
        models,
      ),
      undefined,
      'Invalid image rates must not price text-only receipts',
    );
    for (const tier of ['base', 'longContext']) {
      for (const rate of ['inputPerMillionTokens', 'outputPerMillionTokens']) {
        const pricing = {
          inputPerMillionTokens: 1,
          outputPerMillionTokens: 0,
          longContext: { aboveInputTokens: 100, inputPerMillionTokens: 2, outputPerMillionTokens: 0 },
        };
        if (tier === 'base') pricing[rate as 'inputPerMillionTokens' | 'outputPerMillionTokens'] = invalidRate;
        else pricing.longContext[rate as 'inputPerMillionTokens' | 'outputPerMillionTokens'] = invalidRate;
        for (const input_tokens of [0, 1, 101])
          assert.equal(
            calculateClassifierUsageCost(
              { modelPricing: [{ models: ['test-model'], pricing }] },
              { input_tokens, output_tokens: 0 },
              models,
            ),
            undefined,
          );
      }
    }
  }
});

void test('Unknown pricing preserves successful Answers and raw Usage but excludes Cost and Usage.totalCost', async () => {
  const answers = { q: { type: 'noul', noul: 0.8 } };
  const usage = { input_tokens: 1000, output_tokens: 0 };
  for (const [model, returned, outputUsage] of [
    ['d1.1', 'd1.1', false],
    ['d1.3-ultra', 'd1', true],
  ] as const) {
    let authorization: string | null = null;
    globalThis.fetch = async (_url, init) => {
      authorization = new Headers(init?.headers).get('authorization');
      return Response.json({ model: returned, answers, usage });
    };
    const node = ClassifierEvaluateNodeImpl.create();
    Object.assign(node.data, { provider: 'liquid', model, outputUsage, apiKeySource: 'classifier-settings' });
    const output = await new ClassifierEvaluateNodeImpl(node).process(
      { question1: { type: 'object', value: { questionId: 'q', type: 'noul', instructions: 'Check' } } },
      {
        executor: 'nodejs',
        signal: new AbortController().signal,
        settings: { liquidApiKey: 'shadow-key', classifierProviders: { liquid: { apiKey: 'saved-key' } } },
      } as InternalProcessContext,
    );
    assert.equal(authorization, 'Bearer saved-key');
    assert.deepEqual(output.answers!.value, answers);
    assert.deepEqual(output.usage!.value, usage);
    assert.equal(output.cost!.type, 'control-flow-excluded');
  }
});
