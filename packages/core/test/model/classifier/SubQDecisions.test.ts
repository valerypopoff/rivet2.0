import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import {
  AssembleMessageNodeImpl,
  ClassifierEvaluateNodeImpl,
  ClassifierProfileNodeImpl,
  ClassifierQuestionNodeImpl,
} from '../../../src/index.js';
import {
  getClassifierProvider,
  getClassifierSystemTokenPricing,
  calculateClassifierUsageCost,
  type ClassifierProviderEvaluateArgs,
} from '../../../src/model/classifier/providers.js';
import type { InternalProcessContext } from '../../../src/model/ProcessContext.js';
import type { ClassifierQuestionDefinition } from '../../../src/model/classifier/types.js';

const provider = getClassifierProvider('subq');
const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
});
const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGD4DwABBAEAX+XDSwAAAABJRU5ErkJggg==',
  'base64',
);
const image = (bytes = png, mediaType = 'image/png') => ({
  type: 'image' as const,
  dataUrl: `data:${mediaType};base64,${bytes.toString('base64')}`,
});
const paddedPng = (size: number) => {
  const bytes = Buffer.alloc(size);
  png.copy(bytes);
  return bytes;
};
const questions: ClassifierQuestionDefinition[] = [
  { questionId: 'route', type: 'choice', instructions: { task: 'Route' }, criteria: { yes: ['Ready'], no: null } },
  { questionId: 'score', type: 'score', instructions: 'Rate', criteria: ['Low', { label: 'High' }] },
  { questionId: 'gate', type: 'noul', instructions: 'Ready?' },
];
const response = {
  model: 'subq-snap-1.3',
  answers: {
    route: { type: 'choice', choice: 'yes', confidence: 0.8, probabilities: { yes: 0.8, no: 0.2 } },
    score: {
      type: 'score',
      score: 0.2,
      confidence: 0.8,
      probabilities: { '0': 0.8, '1': 0.2 },
      legend: { '0': 'Low', '1': { label: 'High' } },
    },
    gate: { type: 'noul', noul: 0.9 },
  },
  usage: { input_tokens: 1000, output_tokens: 0 },
};
const args = (model = provider.defaultModel) => ({
  apiKey: 'fixture-key',
  model,
  questions,
  state: { ticket: 'Help', image_url: 'ordinary evidence, not an image part' },
  signal: new AbortController().signal,
});
const context = () =>
  ({
    executor: 'nodejs',
    signal: new AbortController().signal,
    settings: { classifierProviders: { subq: { apiKey: 'fixture-key' } } },
  }) as InternalProcessContext;

void test('SubQ preserves curated model IDs and structured questions on its native authenticated endpoint', async () => {
  assert.equal(provider.defaultModel, 'subq-snap-1.3');
  assert.deepEqual(
    provider.modelOptions?.map(({ value, label }) => ({ value, label })),
    [
      { value: 'subq-snap-1.3', label: 'Snap 1.3' },
      { value: 'subq-snap-latest', label: 'Snap latest' },
      { value: 'subq-snap-1.2', label: 'Snap 1.2 (deprecated)' },
      { value: 'subq-snap-1.1', label: 'Snap 1.1 (deprecated)' },
    ],
  );
  for (const { value: model } of provider.modelOptions!) {
    assert.equal(provider.supportsImages?.(model), true);
    const input = args(model);
    const result = await provider.evaluate({
      ...input,
      fetchImplementation: async (url, init) => {
        assert.equal(url, 'https://api.subq.ai/v1/systemone');
        assert.equal(init?.method, 'POST');
        assert.equal(init?.redirect, 'error');
        assert.deepEqual(init?.headers, { Authorization: 'Bearer fixture-key', 'Content-Type': 'application/json' });
        assert.deepEqual(JSON.parse(String(init?.body)), {
          model,
          state: input.state,
          questions: Object.fromEntries(questions.map(({ questionId, ...question }) => [questionId, question])),
        });
        return Response.json(response);
      },
    });
    assert.deepEqual(result.response, response);
  }
  assert.equal(provider.browserExecutionSupported, false);
  assert.deepEqual(provider.credentialNames, {
    programmaticName: 'subqApiKey',
    environmentVariableName: 'SUBQ_API_KEY',
  });
});

void test('SubQ inline/profile costs distinguish message images from image-like JSON fields', async () => {
  const assembled = await new AssembleMessageNodeImpl(AssembleMessageNodeImpl.create()).process({
    part1: { type: 'string', value: 'Before' },
    part2: { type: 'image', value: { mediaType: 'image/png', data: png } },
    part3: { type: 'string', value: 'After' },
  });
  const json = { images: [image().dataUrl] }; // Explicit JSON stays JSON even when its text is a valid image.
  for (const configurationMode of ['inline', 'profile'] as const)
    for (const { state, wireState, images, cost } of [
      {
        state: assembled.message!,
        wireState: 'Before\n[Image 1]\nAfter',
        images: [{ mediaType: 'image/png', base64: png.toString('base64') }],
        cost: undefined,
      },
      { state: { type: 'object' as const, value: json }, wireState: json, images: undefined, cost: 0.00004 },
    ]) {
      let calls = 0;
      let sent: Record<string, unknown> | undefined;
      globalThis.fetch = async (_url, init) => {
        calls++;
        sent = JSON.parse(String(init?.body));
        return Response.json({ ...response, answers: { gate: response.answers.gate } });
      };
      const node = ClassifierEvaluateNodeImpl.create();
      Object.assign(node.data, {
        provider: 'subq',
        configurationMode,
        outputUsage: true,
      });
      const profile = ClassifierProfileNodeImpl.create();
      profile.data.provider = 'subq';
      const profileOutput =
        configurationMode === 'profile'
          ? await new ClassifierProfileNodeImpl(profile).process({}, { ...context(), node: profile })
          : undefined;
      const outputs = await new ClassifierEvaluateNodeImpl(node).process(
        {
          state,
          question1: { type: 'object', value: questions[2]! },
          ...(profileOutput ? { classifierProfile: profileOutput.profile! } : {}),
        },
        context(),
      );
      assert.equal(calls, 1);
      assert.deepEqual(sent, {
        model: 'subq-snap-1.3',
        state: wireState,
        ...(images ? { images } : {}),
        questions: { gate: { type: 'noul', instructions: questions[2]!.instructions } },
      });
      assert.deepEqual(
        outputs.cost,
        cost === undefined ? { type: 'control-flow-excluded', value: undefined } : { type: 'number', value: cost },
      );
      assert.deepEqual(
        outputs.usage!.value,
        cost === undefined ? response.usage : { ...response.usage, totalCost: cost },
      );
    }
});

void test('SubQ pricing follows documented redirects without guessing image token counts or unknown models', () => {
  assert.deepEqual(getClassifierSystemTokenPricing('subq'), {
    inputPerMillionTokens: 0.04,
    imageInputPerMillionTokens: 0.08,
    outputPerMillionTokens: 0,
  });
  for (const model of ['subq-snap-1.2', 'subq-snap-1.1']) {
    assert.deepEqual(getClassifierSystemTokenPricing('subq', model), {
      inputPerMillionTokens: 0.04,
      outputPerMillionTokens: 0,
    });
  }
  assert.equal(getClassifierSystemTokenPricing('subq', 'subq-snap-latest'), undefined);
  const cost = (requestedModel: string, responseModel: string, hasImageInput?: boolean, input_tokens = 1_000_000) =>
    calculateClassifierUsageCost(
      provider,
      { input_tokens, output_tokens: 999 },
      { requestedModel, responseModel, hasImageInput },
    );
  for (const requestedModel of ['subq-snap-1.3', 'subq-snap-latest', 'subq-snap-1.2', 'subq-snap-1.1']) {
    assert.equal(cost(requestedModel, 'subq-snap-1.3', false), 0.04);
    assert.equal(cost(requestedModel, 'subq-snap-1.3', true), undefined);
  }
  assert.equal(cost('subq-snap-1.3', 'subq-snap-1.3'), undefined, 'Missing evidence metadata is not text-only');
  assert.equal(cost('subq-snap-1.3', 'subq-snap-1.3', true, 0), 0);
  for (const model of ['subq-snap-1.2', 'subq-snap-1.1']) assert.equal(cost(model, model, true), 0.04);
  assert.equal(cost('subq-snap-1.1', 'subq-snap-1.2', true), 0.04);
  for (const [requested, returned] of [
    ['subq-snap-1.3', 'subq-snap-1.2'],
    ['subq-snap-1.3', 'subq-snap-future'],
    ['subq-snap-1.3', 'subq-preview'],
    ['subq-snap-future', 'subq-snap-1.3'],
    ['subq-snap-latest', 'subq-snap-future'],
    ['subq-snap-latest', 'subq-snap-latest'],
  ] as const)
    assert.equal(cost(requested, returned, false), undefined, `${requested} -> ${returned}`);
});

void test('SubQ Snap 1.3 admits higher limits and keeps older provider and resource limits intact', async () => {
  const batch = Array.from({ length: 256 }, (_, i) => ({ ...questions[2]!, questionId: `q${i}` }));
  const criteria = Object.fromEntries(Array.from({ length: 2500 }, (_, i) => [`option${i}`, null]));
  const choice = { ...questions[0]!, criteria };
  const large = [choice, ...batch.slice(1)];
  const attempts: unknown[] = [];
  for (const model of ['subq-snap-1.3', 'subq-snap-latest'])
    await provider.evaluate({
      ...args(model),
      questions: large,
      state: '',
      stateMessages: [{ parts: Array.from({ length: 16 }, () => image()) }],
      onAttempt: (attempt) => attempts.push(attempt.classifierUsage),
      fetchImplementation: async (_url, init) => {
        const request = JSON.parse(String(init?.body));
        assert.equal(request.model, model);
        assert.equal(request.images.length, 16);
        assert.equal(Object.keys(request.questions).length, 256);
        assert.equal(Object.keys(request.questions.route.criteria).length, 2500);
        return Response.json({
          ...response,
          answers: {
            route: {
              type: 'choice',
              choice: 'option0',
              confidence: 1,
              probabilities: Object.fromEntries(Object.keys(criteria).map((key, i) => [key, i === 0 ? 1 : 0])),
            },
            ...Object.fromEntries(batch.slice(1).map(({ questionId }) => [questionId, response.answers.gate])),
          },
        });
      },
    });
  assert.deepEqual(attempts, Array(2).fill({ inputTokens: 1000, outputTokens: 0 }));
  for (const [evidence, message] of [
    [{ questions: [...batch, { ...questions[2]!, questionId: 'overflow' }] }, /at most 256 questions/],
    [{ state: '', stateMessages: [{ parts: Array.from({ length: 17 }, () => image()) }] }, /at most 16 images/],
    [{ questions: [{ ...choice, criteria: { ...criteria, overflow: null } }] }, /2 to 2500 options/],
  ] as const) {
    let calls = 0;
    await assert.rejects(
      provider.evaluate({
        ...args(),
        ...evidence,
        fetchImplementation: async () => {
          calls++;
          return Response.json(response);
        },
      }),
      message,
    );
    assert.equal(calls, 0);
  }
  let calls = 0;
  for (const limited of [provider, getClassifierProvider('jev')]) {
    await assert.rejects(
      limited.evaluate({
        ...args(),
        model: limited === provider ? 'subq-snap-1.2' : limited.defaultModel,
        questions: [{ ...choice, criteria: Object.fromEntries(Object.entries(criteria).slice(0, 256)) }],
        fetchImplementation: async () => {
          calls++;
          return Response.json(response);
        },
      }),
      /at most 255 choice options/,
    );
  }
  assert.equal(calls, 0);
});

void test('SubQ Snap 1.3 admits 23 MiB of images and rejects one decoded byte more before HTTP', async () => {
  const mib = 1024 * 1024;
  const fullImage = image(paddedPng(4 * mib));
  const parts = [...Array(5).fill(fullImage), image(paddedPng(3 * mib))];
  let calls = 0;
  const input = {
    ...args(),
    state: '',
    stateMessages: [{ parts }],
    questions: [questions[2]!],
    fetchImplementation: async (_url: Parameters<typeof fetch>[0], init?: RequestInit) => {
      calls++;
      const bytes = Buffer.byteLength(String(init?.body));
      assert.ok(bytes > 13 * mib && bytes < 32 * mib, 'Large image requests use the 1.3 body budget');
      return Response.json({ ...response, answers: { gate: response.answers.gate } });
    },
  };
  const result = await provider.evaluate(input);
  assert.equal(result.hasImageInput, true);
  await assert.rejects(
    provider.evaluate({ ...input, stateMessages: [{ parts: [...parts.slice(0, -1), image(paddedPng(3 * mib + 1))] }] }),
    /23 MiB decoded in total/,
  );
  assert.equal(calls, 1, 'Oversized images fail before dispatch');
});

void test('SubQ enforces legacy question, image and body limits before HTTP without altering JSON evidence', async () => {
  const invalid: [() => Partial<ClassifierProviderEvaluateArgs>, RegExp][] = [
    [
      () => ({ questions: Array.from({ length: 129 }, (_, i) => ({ ...questions[2]!, questionId: `q${i}` })) }),
      /at most 128 questions/,
    ],
    [() => ({ questions: [{ ...questions[2]!, questionId: 'q'.repeat(101) }] }), /at most 100 characters/],
    [() => ({ state: '', stateMessages: [{ parts: Array.from({ length: 5 }, () => image()) }] }), /at most 4 images/],
    [
      () => ({
        state: '',
        stateMessages: [
          {
            parts: [
              image(Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64'), 'image/gif'),
            ],
          },
        ],
      }),
      /PNG, JPEG and WebP images, not GIF/,
    ],
    [() => ({ state: '', stateMessages: [{ parts: [image(paddedPng(4 * 1024 * 1024 + 1))] }] }), /4 MiB decoded each/],
    [
      () => ({ state: '', stateMessages: [{ parts: Array(3).fill(image(paddedPng(3 * 1024 * 1024))) }] }),
      /8 MiB decoded in total/,
    ],
    [() => ({ state: 'x'.repeat(13 * 1024 * 1024) }), /resource limit/],
    [
      () => ({ model: 'subq-snap-future', state: '', stateMessages: [{ parts: [image()] }] }),
      /does not support Decision AI images/,
    ],
  ];
  for (const [evidence, message] of invalid) {
    let requests = 0;
    await assert.rejects(
      provider.evaluate({
        ...args('subq-snap-1.2'),
        ...evidence(),
        fetchImplementation: async () => {
          requests++;
          return Response.json(response);
        },
      }),
      message,
    );
    assert.equal(requests, 0, 'A rejected input must not reach HTTP');
  }
  const parts = Array(4).fill(image(paddedPng(2 * 1024 * 1024)));
  await provider.evaluate({
    ...args('subq-snap-1.2'),
    state: '',
    stateMessages: [{ parts }],
    fetchImplementation: async (_url, init) => {
      assert.equal(JSON.parse(String(init?.body)).images.length, 4);
      return Response.json(response);
    },
  });
  const batch = Array.from({ length: 128 }, (_, i) => ({
    ...questions[2]!,
    questionId: i ? `q${i}` : '🦊'.repeat(100),
  }));
  await provider.evaluate({
    ...args('subq-snap-1.2'),
    questions: batch,
    fetchImplementation: async () =>
      Response.json({
        ...response,
        answers: Object.fromEntries(batch.map(({ questionId }) => [questionId, response.answers.gate])),
      }),
  });
});

void test('SubQ accepts ordered PNG, JPEG and WebP parts across messages but never downloads remote image content', async () => {
  // JPEG/WebP headers exercise preflight mapping; the HTTP smoke test uses a complete decoded PNG.
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0, 8, 8, 0, 2, 0, 3, 1]);
  const webp = Buffer.alloc(30);
  webp.write('RIFF', 0);
  webp.write('WEBP', 8);
  webp.write('VP8X', 12);
  webp[24] = 2;
  webp[27] = 1;
  await provider.evaluate({
    ...args(),
    state: '',
    stateMessages: [
      { parts: [{ type: 'text', text: 'Before' }, image(), image(jpeg, 'image/jpeg')] },
      { parts: [{ type: 'text', text: 'After' }, image(webp, 'image/webp')] },
    ],
    fetchImplementation: async (_url, init) => {
      const body = JSON.parse(String(init?.body));
      assert.equal(body.state, 'Before\n[Image 1]\n[Image 2]\n\nAfter\n[Image 3]');
      assert.deepEqual(body.images, [
        { mediaType: 'image/png', base64: png.toString('base64') },
        { mediaType: 'image/jpeg', base64: jpeg.toString('base64') },
        { mediaType: 'image/webp', base64: webp.toString('base64') },
      ]);
      return Response.json(response);
    },
  });
  let remoteRequests = 0;
  const rejectFetch: typeof fetch = async () => {
    remoteRequests++;
    throw new Error('Unexpected IO while rejecting remote image evidence');
  };
  globalThis.fetch = rejectFetch;
  await assert.rejects(
    provider.evaluate({
      ...args(),
      state: '',
      stateMessages: [{ parts: [{ type: 'image', dataUrl: 'https://example.com/image.png' }] }],
      fetchImplementation: rejectFetch,
    }),
    /inline base64 PNG/,
  );
  assert.equal(remoteRequests, 0, 'Remote image rejection must precede HTTP');
});

void test('A Question node with expanded Choice criteria falls back from legacy SubQ to the resolved latest alias', async () => {
  const criteria = Object.fromEntries(Array.from({ length: 256 }, (_, i) => [`option${i}`, null]));
  const questionNode = ClassifierQuestionNodeImpl.create();
  Object.assign(questionNode.data, { questionId: 'route', instructions: 'Choose a route', useCriteriaInput: true });
  const question = await new ClassifierQuestionNodeImpl(questionNode).process(
    { criteria: { type: 'object', value: criteria } },
    context(),
  );
  const node = ClassifierEvaluateNodeImpl.create();
  Object.assign(node.data, { configurationMode: 'profile', outputClassifierAttempts: true });
  let calls = 0;
  globalThis.fetch = async (_url, init) => {
    calls++;
    const request = JSON.parse(String(init?.body));
    assert.equal(request.model, 'subq-snap-latest');
    assert.deepEqual(request.questions.route.criteria, criteria);
    return Response.json({
      ...response,
      answers: {
        route: {
          type: 'choice',
          choice: 'option0',
          confidence: 1,
          probabilities: Object.fromEntries(Object.keys(criteria).map((key, i) => [key, i === 0 ? 1 : 0])),
        },
      },
    });
  };
  const outputs = await new ClassifierEvaluateNodeImpl(node).process(
    {
      question1: question.question!,
      classifierProfile: {
        type: 'classifier-config[]',
        value: ['subq-snap-1.2', 'subq-snap-latest'].map((model) => ({
          version: 1,
          configuration: { provider: 'subq', model },
          credential: { value: 'fixture-key' },
        })),
      },
    },
    context(),
  );
  assert.equal(calls, 1, 'The legacy profile fails capability checks without an HTTP request');
  assert.deepEqual(outputs.cost, { type: 'number', value: 0.00004 });
  const attempts = outputs.classifierAttempts!.value as { model: string; outcome: string; failureKind?: string }[];
  assert.deepEqual(
    attempts.map(({ model, outcome, failureKind }) => ({ model, outcome, failureKind })),
    [
      { model: 'subq-snap-1.2', outcome: 'failure', failureKind: 'capability' },
      { model: 'subq-snap-latest', outcome: 'success', failureKind: undefined },
    ],
  );
});
