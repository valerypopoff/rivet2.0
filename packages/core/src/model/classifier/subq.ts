import type { PreparedClassifierEvaluation } from './providers.js';
import { systemOneState, type PreparedClassifierState } from './state.js';

/** Default first. https://docs.subq.ai/using-the-api/release-notes/ (verified 2026-12-10). */
export const SUBQ_DECISION_MODELS = [
  { value: 'subq-snap-1.3', label: 'Snap 1.3', aggregateTokenUsageOnly: true },
  { value: 'subq-snap-latest', label: 'Snap latest' },
  { value: 'subq-snap-1.2', label: 'Snap 1.2 (deprecated)', aggregateTokenUsageOnly: true },
  { value: 'subq-snap-1.1', label: 'Snap 1.1 (deprecated)', aggregateTokenUsageOnly: true },
] as const;

export function subqDecisionLimits(model: string) {
  const snap13 = model === 'subq-snap-1.3' || model === 'subq-snap-latest';
  return {
    maxQuestions: snap13 ? 256 : 128,
    maxImages: snap13 ? 16 : 4,
    maxImageBytes: (snap13 ? 23 : 8) * 1024 * 1024,
    maxRequestBytes: (snap13 ? 32 : 13) * 1024 * 1024,
    maxChoiceOptions: snap13 ? 2500 : 255,
  };
}

/** SubQ separates images from State and requires typed, bare-base64 objects. */
export function subqDecisionState(state: PreparedClassifierState): Record<string, unknown> {
  if (state.kind === 'json') return { state: state.value };
  const wire = systemOneState({ state: '', stateMessages: state.messages });
  return {
    state: wire.state,
    ...(state.images.length
      ? {
          images: state.images.map(({ mediaType, dataUrl }) => ({
            mediaType,
            base64: dataUrl.slice(dataUrl.indexOf(',') + 1),
          })),
        }
      : {}),
  };
}

/** Capability failures allow profile fallback without silently dropping/splitting evidence. */
export function assertSubQDecisionLimits(
  { model, state, questions }: PreparedClassifierEvaluation,
  check: () => void,
): void {
  const limits = subqDecisionLimits(model);
  if (questions.length > limits.maxQuestions)
    throw new Error(`SubQ Snap supports at most ${limits.maxQuestions} questions per request.`);
  for (const question of questions) {
    // JSON Schema string lengths count Unicode code points, not UTF-16 units.
    let characters = 0;
    for (const _character of question.questionId) {
      check();
      if (++characters > 100) throw new Error('SubQ Snap question IDs must contain at most 100 characters.');
    }
  }
  if (state.kind !== 'messages') return;
  if (state.images.length > limits.maxImages)
    throw new Error(`SubQ Snap supports at most ${limits.maxImages} images per request.`);
  let total = 0;
  for (const { mediaType, dataUrl } of state.images) {
    check();
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(mediaType))
      throw new Error('SubQ Snap accepts PNG, JPEG and WebP images, not GIF.');
    const payload = dataUrl.slice(dataUrl.indexOf(',') + 1);
    const bytes = (payload.length / 4) * 3 - (payload.endsWith('==') ? 2 : payload.endsWith('=') ? 1 : 0);
    if (bytes > 4 * 1024 * 1024) throw new Error('SubQ Snap images must not exceed 4 MiB decoded each.');
    total += bytes;
  }
  if (total > limits.maxImageBytes)
    throw new Error(`SubQ Snap images must not exceed ${limits.maxImageBytes / (1024 * 1024)} MiB decoded in total.`);
}
