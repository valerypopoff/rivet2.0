import assert from 'node:assert/strict';
import test from 'node:test';
import { encodeWorkflowResponse, withWorkflowDuration } from '../routes/workflows/workflow-response.js';

const encode = (value: unknown) => encodeWorkflowResponse({ output: { type: 'any', value } }, 17);

void test('workflow response preserves root envelopes, including falsy and typed outputs', () => {
  assert.equal(encode(null), 'null');
  assert.equal(encode(undefined), 'null');
  assert.equal(encode(false), 'false');
  assert.equal(encode(0), '0');
  assert.equal(encode(''), '""');
  assert.equal(encode([1, null]), '[1,null]');
  assert.equal(encode({ value: 1 }), '{"value":1,"durationMs":17}');
  assert.equal(encode({ durationMs: 0 }), '{"durationMs":0}');
  assert.equal(encode({ durationMs: undefined }), '{}');
  assert.equal(
    encodeWorkflowResponse({ output: { type: 'number', value: 4 } }, 17),
    '{"output":{"type":"number","value":4},"durationMs":17}',
  );
});

void test('duration decoration precedes authored getters and root toJSON', () => {
  const reads: string[] = [];
  const root = {
    get value() {
      reads.push('getter');
      return 3;
    },
    toJSON(this: { value: number; durationMs?: number }) {
      reads.push('toJSON');
      return { value: this.value, durationSeen: this.durationMs };
    },
  };
  assert.equal(encode(root), '{"value":3,"durationSeen":17}');
  assert.deepEqual(reads, ['getter', 'toJSON']);
  assert.equal(Object.hasOwn(root, 'durationMs'), false);
  assert.equal(encode({ toJSON: () => undefined }), undefined);
  assert.equal(encode({ nested: { toJSON: () => 'nested' } }), '{"nested":"nested","durationMs":17}');
});

void test('root Date, Buffer and inherited/nonenumerable properties retain direct response behavior', () => {
  assert.equal(encode(new Date('2026-01-02T03:04:05.000Z')), '{"durationMs":17}');
  assert.equal(encode(Buffer.from([1, 2])), '{"0":1,"1":2,"durationMs":17}');
  const inherited = Object.create({ durationMs: 8 }) as Record<string, unknown>;
  inherited.value = 2;
  assert.equal(encode(inherited), '{"value":2,"durationMs":17}');
  const hidden = Object.defineProperty({ value: 2 }, 'durationMs', { value: 8 });
  assert.equal(withWorkflowDuration(hidden, 17), hidden);
  assert.equal(encode(hidden), '{"value":2}');
});

void test('serialization errors are preserved rather than converted to successful payloads', () => {
  assert.throws(() => encode({ value: 1n }), TypeError);
  const cycle: Record<string, unknown> = {};
  cycle.self = cycle;
  assert.throws(() => encode(cycle), TypeError);
  const failure = new Error('authored getter failed');
  assert.throws(
    () =>
      encode({
        get value() {
          throw failure;
        },
      }),
    (error) => error === failure,
  );
  assert.throws(
    () =>
      encode({
        toJSON() {
          throw failure;
        },
      }),
    (error) => error === failure,
  );
});
