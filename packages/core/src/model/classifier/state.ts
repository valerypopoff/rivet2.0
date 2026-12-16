import type { DataValue } from '../DataValue.js';
import {
  prepareClassifierImageText,
  prepareNativeClassifierImage,
  inspectClassifierImage,
  type PreparedClassifierImage,
} from './images.js';
import { snapshotClassifierJson, classifierArrayValues, classifierDataProperty } from './json.js';
import { ClassifierValueBudget, CLASSIFIER_LIMITS, type ClassifierPreparationCheck } from './limits.js';

export type ClassifierStatePart = { type: 'text'; text: string } | { type: 'image'; dataUrl: string };
export type ClassifierStateMessage = { parts: ClassifierStatePart[] };
/** Compatibility input/output used by direct provider callers and normalization helpers. */
export type ClassifierState = {
  state: string | Record<string, unknown> | unknown[];
  stateMessages?: ClassifierStateMessage[];
};
export type PreparedClassifierState =
  | { kind: 'json'; value: ClassifierState['state'] }
  | { kind: 'messages'; messages: ClassifierStateMessage[]; images: PreparedClassifierImage[] };

const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const nativeImage = (value: unknown) =>
  record(value) &&
  (classifierDataProperty(value, 'type') === 'image' ||
    ('mediaType' in value && classifierDataProperty(value, 'data') instanceof Uint8Array));
const message = (value: unknown): value is Record<string, unknown> =>
  record(value) && 'type' in value && 'message' in value;

type JsonStateMode = 'normalize' | 'strict';

/** State uses JSON's undefined handling; reused Question input parsing keeps strict JSON. */
function snapshotJsonState(
  value: unknown,
  budget: ClassifierValueBudget,
  jsonMode: JsonStateMode = 'normalize',
): ClassifierState['state'] {
  return budget.inspect(value, { label: 'State', copy: true, normalizeUndefined: jsonMode === 'normalize' })
    .value as ClassifierState['state'];
}

/** Graph and direct provider calls converge here; no caller can bypass preparation. */
export function prepareClassifierState(
  input: ClassifierState & { stateInput?: DataValue },
  budget: ClassifierValueBudget,
): PreparedClassifierState {
  if (input.stateInput !== undefined) {
    if (input.state !== '' || input.stateMessages !== undefined)
      throw new Error('Rivet State input and provider State cannot be supplied together.');
    return prepareRivetState(input.stateInput, budget);
  }
  if (input.stateMessages === undefined) {
    if (typeof input.state !== 'string' && !record(input.state) && !Array.isArray(input.state))
      throw new Error('State must be text, a JSON object or an array.');
    return { kind: 'json', value: snapshotJsonState(input.state, budget) };
  }
  if (input.state !== '')
    throw new Error('Structured State and multimodal State messages cannot be supplied together.');
  const messages = snapshotClassifierJson(input.stateMessages, 'State', budget);
  const images = inspectStateMessages(messages, budget.check);
  return { kind: 'messages', messages: messages as ClassifierStateMessage[], images };
}

/** Normalize a Rivet input with the caller's cumulative budget and selected JSON policy. */
export function normalizeClassifierState(
  input: DataValue | undefined,
  budget: ClassifierValueBudget = new ClassifierValueBudget(),
  jsonMode: JsonStateMode = 'normalize',
): ClassifierState {
  const state =
    input === undefined
      ? { kind: 'json' as const, value: snapshotJsonState('', budget, jsonMode) }
      : prepareRivetState(input, budget, jsonMode);
  return state.kind === 'json' ? { state: state.value } : { state: '', stateMessages: state.messages };
}

function prepareRivetState(
  input: DataValue,
  budget: ClassifierValueBudget,
  jsonMode: JsonStateMode = 'normalize',
): PreparedClassifierState {
  const check = budget.check;
  if (input === null || typeof input !== 'object' || Array.isArray(input))
    throw new Error('State input must contain a Rivet data value.');
  const type = classifierDataProperty(input, 'type');
  const value = classifierDataProperty(input, 'value');
  if (typeof type !== 'string') throw new Error('State input type must be a string.');
  if (
    ![
      'string',
      'string[]',
      'image',
      'image[]',
      'chat-message',
      'chat-message[]',
      'object',
      'object[]',
      'any',
      'any[]',
    ].includes(type)
  )
    throw new Error(`Unsupported State input type '${type}'.`);
  if (type.endsWith('[]') && !Array.isArray(value)) throw new Error('State array input must contain an array.');
  if (type === 'string' && typeof value !== 'string') throw new Error('State string input must contain a string.');
  if (type === 'object' && !record(value) && !Array.isArray(value))
    throw new Error('State object input must contain a JSON object or array.');
  if ((type === 'image' || type === 'chat-message') && Array.isArray(value))
    throw new Error('State scalar input must not contain an array.');
  // Explicit structured evidence needs just one validating/copying traversal.
  if (type === 'object' || type === 'object[]')
    return { kind: 'json', value: snapshotJsonState(value, budget, jsonMode) };

  // Ambiguous/multimodal inputs must be bounded before image inspection/encoding.
  budget.inspect(value);
  const imageTexts = new Map<string, PreparedClassifierImage>();
  const textImage = (text: string) => {
    const image = imageTexts.get(text) ?? prepareClassifierImageText(text, check);
    if (image) imageTexts.set(text, image);
    return image;
  };
  const hasContent = (item: unknown) =>
    nativeImage(item) || message(item) || (typeof item === 'string' && textImage(item) !== undefined);
  const arrayHasContent = () => {
    for (const item of classifierArrayValues(value as unknown[], 'State')) {
      check();
      if (hasContent(item)) return true;
    }
    return false;
  };
  const contentType = ['image', 'image[]', 'string[]', 'chat-message', 'chat-message[]'].includes(type);
  const inferredContent =
    (type === 'any' || type === 'any[]') && (hasContent(value) || (Array.isArray(value) && arrayHasContent()));
  if (!(contentType || inferredContent || (type === 'string' && textImage(value as string)))) {
    if (typeof value !== 'string' && !record(value) && !Array.isArray(value))
      throw new Error('State must be text, a JSON object/array, images, or user messages.');
    // Text is already detached. Ambiguous JSON additionally needs plain-data validation.
    return {
      kind: 'json',
      value: typeof value === 'string' ? value : snapshotJsonState(value, new ClassifierValueBudget(check), jsonMode),
    };
  }

  const values = Array.isArray(value) ? value : [value];
  if (type === 'image[]' && values.length > 128) throw new Error('State must contain at most 128 images.');
  const messages: ClassifierStateMessage[] = [];
  const images: PreparedClassifierImage[] = [];
  let partCount = 0;
  const imagePart = (prepare: () => PreparedClassifierImage): ClassifierStatePart => {
    if (images.length >= 128) throw new Error('State must contain at most 128 images.');
    const image = prepare();
    images.push(image);
    return { type: 'image', dataUrl: image.dataUrl };
  };
  let parts: ClassifierStatePart[] = [];
  const flush = () => {
    if (parts.length) {
      if (messages.length >= CLASSIFIER_LIMITS.messages) throw new Error('State has too many messages.');
      messages.push({ parts });
      parts = [];
    }
  };
  const part = (item: unknown): ClassifierStatePart => {
    check();
    if (++partCount > CLASSIFIER_LIMITS.parts) throw new Error('State has too many content parts.');
    if (typeof item === 'string') {
      const image = textImage(item);
      return image ? imagePart(() => image) : { type: 'text', text: item };
    }
    if (nativeImage(item)) return imagePart(() => prepareNativeClassifierImage(item, check));
    throw new Error('Multimodal State accepts only text, native images, image data URLs, and user messages.');
  };
  for (const item of classifierArrayValues(values, 'State')) {
    check();
    if (type === 'image' || type === 'image[]') {
      if (++partCount > CLASSIFIER_LIMITS.parts) throw new Error('State has too many content parts.');
      parts.push(imagePart(() => prepareNativeClassifierImage(item, check)));
    } else if (type === 'string[]' && typeof item !== 'string') {
      throw new Error('State string array must contain only strings.');
    } else if (message(item)) {
      if (classifierDataProperty(item, 'type') !== 'user' || 'function_call' in item || 'function_calls' in item)
        throw new Error(
          'Decision AI State supports only user messages, not system, developer, assistant, or tool messages.',
        );
      flush();
      if (messages.length >= CLASSIFIER_LIMITS.messages) throw new Error('State has too many messages.');
      const contentValue = classifierDataProperty(item, 'message');
      const content = Array.isArray(contentValue) ? contentValue : [contentValue];
      messages.push({
        parts: content.length
          ? Array.from(classifierArrayValues(content, 'State'), part)
          : [{ type: 'text', text: '' }],
      });
    } else {
      if (type === 'chat-message' || type === 'chat-message[]')
        throw new Error('State must contain valid user messages.');
      parts.push(part(item));
    }
  }
  flush();
  return messages.length ? { kind: 'messages', messages, images } : { kind: 'json', value: '' };
}

export function inspectStateMessages(messages: unknown, check: ClassifierPreparationCheck): PreparedClassifierImage[] {
  if (!Array.isArray(messages)) throw new Error('State messages must be an array.');
  if (messages.length > CLASSIFIER_LIMITS.messages) throw new Error('State has too many messages.');
  const images: PreparedClassifierImage[] = [];
  let parts = 0;
  for (const message of messages) {
    if (!record(message) || !Array.isArray(message.parts)) throw new Error('State message parts must be an array.');
    for (const part of message.parts) {
      check();
      if (++parts > CLASSIFIER_LIMITS.parts) throw new Error('State has too many content parts.');
      if (!record(part)) throw new Error('Invalid State content part.');
      if (part.type === 'image' && typeof part.dataUrl === 'string') {
        if (images.length >= 128) throw new Error('State must contain at most 128 images.');
        images.push({ ...inspectClassifierImage(part.dataUrl, check), dataUrl: part.dataUrl });
      } else if (part.type !== 'text' || typeof part.text !== 'string') throw new Error('Invalid State content part.');
    }
  }
  return images;
}

/** Keep captions and separators in order. OpenRouter and Perplexity use strings and image_url parts. */
export function inlineDecisionMessages(
  state: Extract<PreparedClassifierState, { kind: 'messages' }>,
  encode: (part: string | PreparedClassifierImage) => unknown = (part) =>
    typeof part === 'string' ? part : { type: 'image_url', image_url: { url: part.dataUrl } },
): unknown {
  if (!state.images.length) return systemOneState({ state: '', stateMessages: state.messages }).state;
  const blocks: unknown[] = [];
  let imageIndex = 0;
  for (const [messageIndex, message] of state.messages.entries()) {
    if (messageIndex) blocks.push(encode('\n\n'));
    for (const [partIndex, part] of message.parts.entries()) {
      if (partIndex) blocks.push(encode('\n'));
      blocks.push(encode(part.type === 'text' ? part.text : state.images[imageIndex++]!));
    }
  }
  return blocks;
}

/** System One separates images; numbered placeholders retain caption/image associations. */
export function systemOneState(input: ClassifierState): { state: ClassifierState['state']; images?: string[] } {
  if (!input.stateMessages) return { state: input.state };
  const images: string[] = [];
  const state = input.stateMessages
    .map(({ parts }) =>
      parts
        .map((part) => {
          if (part.type === 'text') return part.text;
          images.push(part.dataUrl);
          return `[Image ${images.length}]`;
        })
        .join('\n'),
    )
    .join('\n\n');
  return { state, ...(images.length ? { images } : {}) };
}
