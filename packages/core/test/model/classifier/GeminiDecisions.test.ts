import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import {
  ClassifierEvaluateNodeImpl,
  ClassifierProfileNodeImpl,
  getClassifierProvider,
  type InternalProcessContext,
} from '../../../src/index.js';
import type { ClassifierQuestionDefinition } from '../../../src/model/classifier/types.js';

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
});

const model = 'gemini-decision-2';
const google = getClassifierProvider('google');
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==';
const image = `data:image/png;base64,${png}`;
const questions: ClassifierQuestionDefinition[] = [
  {
    questionId: '__proto__',
    type: 'choice',
    instructions: { task: 'Route' },
    criteria: { 'Support team': null, sales: ['Orders'] },
  },
  { questionId: 'rating', type: 'score', instructions: 'Rate', criteria: ['Low', 'High'] },
  { questionId: 'defect', type: 'noul', instructions: 'Damaged?', criteria: { true: 'Broken', false: 'Intact' } },
];
const answers = {
  ['__proto__']: {
    type: 'choice',
    choice: 'sales',
    probabilities: { 'Support team': 0.2, sales: 0.8 },
    confidence: 0.8,
  },
  rating: {
    type: 'score',
    score: 0.35,
    legend: { 0: 'Low', 1: 'High' },
    probabilities: { 0: 0.65, 1: 0.35 },
    confidence: 0.52,
  },
  defect: { type: 'noul', noul: 0.23, confidence: 0.77 },
};
const usage = {
  total_input_tokens: 1000,
  total_output_tokens: 0,
  total_tokens: 1000,
  input_tokens_by_modality: [{ modality: 'text', tokens: 1000 }],
};
const args = { state: 'Example', questions, model, apiKey: 'fixture', signal: new AbortController().signal };

test('Google inline default and pinned Profile send identical native decisions and retain raw diagnostics', async () => {
  const context = {
    executor: 'nodejs',
    signal: args.signal,
    settings: { classifierProviders: { google: { apiKey: 'private-google-key' } } },
    project: { metadata: { id: 'test' }, graphs: {} },
  } as InternalProcessContext;
  const node = ClassifierEvaluateNodeImpl.create();
  Object.assign(node.data, {
    provider: 'google',
    outputRequestBody: true,
    outputResponseBody: true,
    outputUsage: true,
  });
  const profile = ClassifierProfileNodeImpl.create();
  Object.assign(profile.data, { provider: 'google', model });
  const configured = await new ClassifierProfileNodeImpl(profile).process({}, { ...context, node: profile });
  const inputs = {
    state: { type: 'object' as const, value: { item: 'Cup' } },
    question1: { type: 'object[]' as const, value: questions },
  };
  const sent: unknown[] = [];
  globalThis.fetch = async (url, init) => {
    assert.equal(url, 'https://generativelanguage.googleapis.com/v1beta/decisions');
    const headers = new Headers(init?.headers);
    assert.equal(headers.get('x-goog-api-key'), 'private-google-key');
    assert.equal(headers.has('Authorization'), false);
    sent.push(JSON.parse(String(init?.body)));
    return Response.json({ answers, usage });
  };
  const inline = await new ClassifierEvaluateNodeImpl(node).process(inputs, context);
  node.data.configurationMode = 'profile';
  node.data.provider = 'jev';
  const viaProfile = await new ClassifierEvaluateNodeImpl(node).process(
    { ...inputs, classifierProfile: configured.profile! },
    context,
  );
  assert.deepEqual(viaProfile, inline);
  assert.deepEqual(sent, [inline.requestBody!.value, inline.requestBody!.value]);
  assert.deepEqual(sent[0], {
    model,
    input: '{"item":"Cup"}',
    questions: {
      ['__proto__']: {
        type: 'choice',
        instructions: '{"task":"Route"}',
        criteria: { 'Support team': '', sales: '["Orders"]' },
      },
      rating: { type: 'score', instructions: 'Rate', criteria: ['Low', 'High'] },
      defect: {
        type: 'noul',
        instructions: 'Damaged?',
        criteria: { true_description: 'Broken', false_description: 'Intact' },
      },
    },
  });
  assert.deepEqual(inline.answers!.value, answers);
  assert.deepEqual(inline.responseBody!.value, { answers, usage });
  assert.deepEqual(inline.usage!.value, { input_tokens: 1000, output_tokens: 0, totalCost: 0.0001 });
  assert.equal(inline.cost!.value, 0.0001);
  assert.doesNotMatch(JSON.stringify([inline, viaProfile, profile.data]), /private-google-key/);
});

test('Google preserves text and image order in native content blocks', async () => {
  const gif = 'R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
  const result = await google.evaluate({
    ...args,
    state: '',
    stateInput: {
      type: 'chat-message[]',
      value: [
        { type: 'user', message: ['before', image, 'after'] },
        { type: 'user', message: [`data:image/gif;base64,${gif}`] },
      ],
    },
    fetchImplementation: async () => Response.json({ answers, usage }),
  });
  assert.deepEqual(result.requestBody.input, [
    { type: 'text', text: 'before' },
    { type: 'text', text: '\n' },
    { type: 'image', mime_type: 'image/png', data: png },
    { type: 'text', text: '\n' },
    { type: 'text', text: 'after' },
    { type: 'text', text: '\n\n' },
    { type: 'image', mime_type: 'image/gif', data: gif },
  ]);
  assert.equal(result.response.model, model);
});

test('OpenRouter sends Gemini captions as strings and prices its canonical response ID', async () => {
  const routed = 'google/gemini-decision-2';
  const canonical = 'google/gemini-decision-2-20261215';
  for (const selected of [routed, canonical]) {
    const receipts: unknown[] = [];
    const result = await getClassifierProvider('openrouter').evaluate({
      ...args,
      model: selected,
      state: '',
      stateInput: { type: 'string[]', value: ['before', image, 'after'] },
      onAttempt: (attempt) => receipts.push(attempt.classifierUsage),
      fetchImplementation: async (url, init) => {
        assert.equal(url, 'https://openrouter.ai/api/v1/decisions');
        const headers = new Headers(init?.headers);
        assert.equal(headers.get('authorization'), 'Bearer fixture');
        assert.equal(headers.has('x-goog-api-key'), false);
        return Response.json({ model: canonical, answers, usage: { input_tokens: 1000, output_tokens: 0 } });
      },
    });
    const body = result.requestBody;
    assert.equal(body.model, selected);
    assert.equal('input' in body, false);
    assert.deepEqual(body.state, ['before', '\n', { type: 'image_url', image_url: { url: image } }, '\n', 'after']);
    assert.deepEqual(
      (body.questions as Record<string, { criteria?: unknown }>).defect!.criteria,
      questions[2]!.criteria,
    );
    assert.equal(result.response.model, canonical);
    assert.deepEqual(receipts, [{ inputTokens: 1000, outputTokens: 0, estimatedCostUsd: 0.0001 }]);
  }
});

test('Gemini preserves boundary-length Unicode Choice keys and keeps JSON media references inert', async () => {
  const key = '🍎'.repeat(128);
  const id = 'q'.repeat(64);
  const state = [{ type: 'image_url', image_url: { url: 'https://example.invalid/private.png' } }];
  const result = await getClassifierProvider('openrouter').evaluate({
    ...args,
    state,
    model: 'google/gemini-decision-2',
    questions: [{ questionId: id, type: 'choice', instructions: 'Pick', criteria: { [key]: '', other: '' } }],
    fetchImplementation: async () =>
      Response.json({
        model: 'google/gemini-decision-2',
        answers: { [id]: { type: 'choice', choice: key, confidence: 1, probabilities: { [key]: 1, other: 0 } } },
        usage: { input_tokens: 1000, output_tokens: 0 },
      }),
  });
  assert.equal(result.requestBody.state, JSON.stringify(state));
  assert.deepEqual(Object.keys(result.requestBody.questions as object), [id]);
});

test('Gemini rejects unsupported inputs before HTTP', async () => {
  const q = questions[2]!;
  for (const input of [
    { state: '' },
    { questions: [{ ...q, questionId: 'bad id' }] },
    { questions: [{ ...q, questionId: 'a'.repeat(65) }] },
    { questions: [{ ...questions[0]!, criteria: { ['🍎'.repeat(129)]: '', other: '' } }] },
    { questions: [{ ...questions[0]!, criteria: { 'a\u00a0b': '', other: '' } }] },
    { questions: [{ ...questions[0]!, criteria: { ' bad': '', other: '' } }] },
    { questions: [{ ...questions[1]!, criteria: ['Low', null] }] },
    {
      questions: [
        { ...q, instructions: '', instructionsMessages: [{ parts: [{ type: 'image' as const, dataUrl: image }] }] },
      ],
    },
  ]) {
    await assert.rejects(
      google.evaluate({ ...args, ...input, fetchImplementation: async () => assert.fail('Unexpected HTTP') }),
      { kind: 'capability' },
    );
  }
});

test('Google rejects malformed token counts', async () => {
  await assert.rejects(
    google.evaluate({
      ...args,
      fetchImplementation: async () =>
        Response.json({ answers, usage: { total_input_tokens: '1000', total_output_tokens: 0 } }),
    }),
    /usage.input_tokens/,
  );
});
