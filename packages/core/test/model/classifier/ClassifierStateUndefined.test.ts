import { strict as assert } from 'node:assert';
import { afterEach, test } from 'node:test';
import { ClassifierEvaluateNodeImpl } from '../../../src/model/nodes/ClassifierEvaluateNode.js';
import { ClassifierQuestionNodeImpl } from '../../../src/model/nodes/ClassifierQuestionNode.js';
import { classifierProviders } from '../../../src/model/classifier/providers.js';
import { normalizeClassifierState, prepareClassifierState } from '../../../src/model/classifier/state.js';
import { ClassifierValueBudget } from '../../../src/model/classifier/limits.js';
import type { DataValue } from '../../../src/model/DataValue.js';
import type { InternalProcessContext } from '../../../src/model/ProcessContext.js';
import type { Inputs } from '../../../src/model/GraphProcessor.js';
import { testProcessContext } from '../../testUtils.js';

const question = { questionId: 'q', type: 'noul' as const, instructions: 'Check state' };
const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
});

function processContext(): InternalProcessContext {
  const base = testProcessContext();
  base.settings = { ...base.settings, classifierProviders: { jev: { apiKey: 'fixture' } } };
  return {
    ...base,
    executor: 'nodejs',
    signal: new AbortController().signal,
  } as InternalProcessContext;
}

function fixture() {
  const shared = { keep: 1, missing: undefined };
  const value = {
    missing: undefined,
    nested: shared,
    items: [undefined, shared, null, false, 0, '', 'undefined'],
    ['__proto__']: 'ordinary data',
    toJSON: 'ordinary data',
  };
  const expected = {
    nested: { keep: 1 },
    items: [null, { keep: 1 }, null, false, 0, '', 'undefined'],
    ['__proto__']: 'ordinary data',
    toJSON: 'ordinary data',
  };
  return { value, expected };
}

test('Structured State normalizes undefined recursively without mutating or retaining upstream references', () => {
  for (const type of ['object', 'any', 'object[]', 'any[]'] as const) {
    const { value, expected } = fixture();
    Object.freeze(value.nested);
    Object.freeze(value.items);
    Object.freeze(value);
    const array = type.endsWith('[]');
    const input = array ? Object.freeze([undefined, value]) : value;
    const snapshot = normalizeClassifierState({ type, value: input } as DataValue).state;
    assert.deepEqual(snapshot, array ? [null, expected] : expected);
    const object = (array ? (snapshot as unknown[])[1] : snapshot) as typeof expected;
    assert.notEqual(snapshot, input);
    assert.notEqual(object.nested, value.nested);
    assert.notEqual(object.items, value.items);
    assert.notEqual(object.nested, object.items[1], 'Repeated references are detached individually');
    object.nested.keep = 2;
    assert.equal(value.nested.keep, 1);
    assert.ok(Object.hasOwn(value, 'missing'));
    assert.ok(Object.hasOwn(value.nested, 'missing'));
    assert.equal(value.items[0], undefined);
  }
  const value = Object.assign(Object.create(null), { keep: null, missing: undefined });
  assert.deepEqual(normalizeClassifierState({ type: 'object', value }).state, { keep: null });
});

test('Every direct provider normalizes object and array State and reports the exact wire body', async () => {
  for (const provider of classifierProviders) {
    for (const array of [false, true]) {
      const { value, expected } = fixture();
      const requests: Record<string, unknown>[] = [];
      const result = await provider.evaluate({
        apiKey: 'fixture',
        model: provider.defaultModel,
        state: array ? [undefined, value] : value,
        questions: [question],
        signal: new AbortController().signal,
        timeoutMs: 1000,
        fetchImplementation: async (_url, options) => {
          requests.push(JSON.parse(options!.body as string));
          return Response.json({
            model: provider.defaultModel,
            answers:
              provider.id === 'openai'
                ? [{ name: 'q', type: 'predicate', probability: 0.8 }]
                : { q: { type: 'noul', noul: 0.8 } },
            usage: { input_tokens: 1, output_tokens: 0 },
          });
        },
      });
      assert.equal(requests.length, 1);
      const wire = requests[0]!;
      const sent = provider.id === 'openai' ? JSON.parse(wire.input as string) : wire.state;
      assert.deepEqual(sent, array ? [null, expected] : expected, `${provider.id}/${array ? 'array' : 'object'}`);
      assert.deepEqual(result.requestBody, wire);
      assert.deepEqual(result.response.answers.q, { type: 'noul', noul: 0.8 });
    }
  }
});

test('Undefined normalization rejects unsafe values without invoking getters or serialization hooks', () => {
  let reads = 0;
  const hook = () => {
    reads++;
    return undefined;
  };
  const getter = Object.defineProperty({ missing: undefined }, 'hidden', { enumerable: true, get: hook });
  const arrayGetter = Object.defineProperty([undefined], '0', { get: hook });
  const cycle: Record<string, unknown> = { missing: undefined };
  cycle.self = cycle;
  const unsafe: Array<{ name: string; value: unknown; error: RegExp }> = [
    { name: 'object getter', value: getter, error: /own data properties/ },
    { name: 'array getter', value: arrayGetter, error: /own data properties/ },
    { name: 'callable toJSON', value: { missing: undefined, toJSON: hook }, error: /serialization hooks/ },
    {
      name: 'toJSON getter',
      value: Object.defineProperty({ missing: undefined }, 'toJSON', { get: hook }),
      error: /serialization hooks/,
    },
    { name: 'sparse array', value: [undefined, , 'tail'], error: /sparse arrays/ },
    { name: 'cycle', value: cycle, error: /circular reference/ },
    { name: 'non-plain object', value: { missing: undefined, value: new Date() }, error: /plain JSON objects/ },
  ];
  for (const [name, value] of Object.entries({
    function: () => undefined,
    symbol: Symbol('value'),
    bigint: 1n,
    NaN,
    Infinity,
  })) {
    unsafe.push({ name, value: { missing: undefined, value }, error: /not JSON-compatible/ });
  }
  for (const { name, value, error } of unsafe)
    assert.throws(() => normalizeClassifierState({ type: 'object', value } as DataValue), error, name);
  assert.equal(reads, 0);
});

test('Undefined State normalization retains byte, expanded-value, depth and cancellation limits', () => {
  assert.throws(
    () =>
      normalizeClassifierState(
        { type: 'object', value: { ['x'.repeat(1024)]: undefined } },
        new ClassifierValueBudget(undefined, 128),
      ),
    /resource limit/,
  );
  const omitted = Object.fromEntries(Array.from({ length: 50_000 }, (_, index) => [`missing${index}`, undefined]));
  assert.throws(
    () => normalizeClassifierState({ type: 'object[]', value: [omitted, omitted] }),
    /too many expanded values/,
  );
  let deep: Record<string, unknown> = { missing: undefined };
  for (let depth = 0; depth < 64; depth++) deep = { nested: deep };
  assert.throws(() => normalizeClassifierState({ type: 'object', value: deep }), /maximum nesting depth/);
  let checks = 0;
  const stop = new Error('cancelled');
  assert.throws(
    () =>
      normalizeClassifierState(
        { type: 'object', value: omitted },
        new ClassifierValueBudget(() => {
          if (++checks === 100) throw stop;
        }),
      ),
    (error) => error === stop,
  );
});

test('Omitted State fields retain the combined State and Question budget in inline and profile execution', async () => {
  const state = Object.fromEntries(Array.from({ length: 60_000 }, (_, index) => [`missing${index}`, undefined]));
  const largeQuestion = { ...question, instructions: Array(60_000).fill('criterion') };
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    return Response.json({
      model: 'jev-latest',
      answers: { q: { type: 'noul', noul: 0.8 } },
      usage: { input_tokens: 1, output_tokens: 0 },
    });
  };
  for (const configurationMode of ['inline', 'profile'] as const) {
    const node = ClassifierEvaluateNodeImpl.create();
    node.data.configurationMode = configurationMode;
    const inputs: Record<string, DataValue> = {
      state: { type: 'object', value: state },
      question1: { type: 'object', value: largeQuestion },
      classifierProfile: {
        type: 'classifier-config',
        value: {
          version: 1,
          configuration: { provider: 'jev', model: 'jev-latest' },
          credential: { value: 'fixture' },
        },
      },
    };
    await assert.rejects(
      new ClassifierEvaluateNodeImpl(node).process(inputs as Inputs, processContext()),
      /too many expanded values/,
      configurationMode,
    );
  }
  assert.equal(calls, 0);
});

test('Question inputs, entries, multimodal snapshots and explicitly undefined State roots retain strict validation', async () => {
  const node = ClassifierQuestionNodeImpl.create();
  Object.assign(node.data, { questionId: 'q', questionType: 'noul', useInstructionsInput: true });
  for (const type of ['object', 'any', 'object[]', 'any[]'] as const) {
    const value = type.endsWith('[]') ? [undefined] : { nested: { missing: undefined } };
    const inputs: Record<string, DataValue> = { instructions: { type, value } as DataValue };
    await assert.rejects(
      new ClassifierQuestionNodeImpl(node).process(inputs as Inputs, processContext()),
      /JSON-compatible/,
      type,
    );
  }
  assert.throws(
    () =>
      prepareClassifierState(
        { state: '', stateMessages: [{ parts: [{ type: 'text', text: 'caption', missing: undefined }] }] } as any,
        new ClassifierValueBudget(),
      ),
    /JSON-compatible/,
  );
  assert.throws(() => normalizeClassifierState({ type: 'any', value: undefined }), /State must be/);
  assert.deepEqual(normalizeClassifierState(undefined), { state: '' });
});
