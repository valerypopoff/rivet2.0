import assert from 'node:assert/strict';
import test from 'node:test';
import type { PortId } from '@valerypopoff/rivet2-core';
import {
  hasDisplayableInterpolationInputs,
  parseWithRecordedInputs,
  shouldShowStructuredOutputDetails,
} from './parsedSourceDisplayUtils.js';

test('hasDisplayableInterpolationInputs uses shared interpolation discovery while ignoring reserved names', () => {
  assert.equal(hasDisplayableInterpolationInputs('return {{value}};'), true);
  assert.equal(
    hasDisplayableInterpolationInputs('return {{item}} + {{index}} + {{array}};', {
      reservedInputNames: new Set(['item', 'index', 'array']),
    }),
    false,
  );
  assert.equal(
    hasDisplayableInterpolationInputs('return {{item}} + {{factor}};', {
      reservedInputNames: new Set(['item', 'index', 'array']),
    }),
    true,
  );
  assert.equal(hasDisplayableInterpolationInputs('return "{{{escaped}}}";'), false);
});

test('shouldShowStructuredOutputDetails hides details only in compact output previews', () => {
  assert.equal(shouldShowStructuredOutputDetails('compact'), false);
  assert.equal(shouldShowStructuredOutputDetails('expanded-preview'), true);
  assert.equal(shouldShowStructuredOutputDetails('full'), true);
});

test('source reconstruction distinguishes captured empty inputs from missing observations', () => {
  const refs = { get: () => undefined };
  const parse = (inputs: object) => Object.keys(inputs).join(',');
  assert.equal(parseWithRecordedInputs({}, refs, parse), '');
  assert.equal(parseWithRecordedInputs(undefined, refs, parse), null);
  assert.equal(
    parseWithRecordedInputs(
      {
        ['available' as PortId]: { type: 'string', storage: 'inline', value: 'available' },
        ['missing' as PortId]: {
          type: 'string',
          storage: 'ref',
          refId: 'expired',
          preview: { kind: 'text', excerpt: 'old', totalChars: 3, lineCount: 1 },
        },
      },
      refs,
      parse,
    ),
    null,
  );
});
