import type { PreparedClassifierEvaluation } from './providers.js';
import { isRecord, responseField } from './response.js';
import { inlineDecisionMessages, systemOneState, type PreparedClassifierState } from './state.js';
import type { ClassifierEntry, PreparedClassifierQuestion } from './types.js';

type Route = 'google' | 'openrouter';

function text(value: ClassifierEntry): string {
  return typeof value === 'string' ? value : JSON.stringify(value);
}

/** https://ai.google.dev/gemini-api/docs/decisions#limits */
export function assertGeminiDecisionLimits(
  { state, questions }: PreparedClassifierEvaluation,
  check: () => void,
): void {
  const empty =
    state.kind === 'json'
      ? typeof state.value === 'string' && !state.value.trim()
      : !state.messages.some(({ parts }) => parts.some((part) => part.type === 'image' || part.text.trim()));
  if (empty) throw new Error('Gemini Decisions requires nonempty State.');
  for (const question of questions) {
    check();
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(question.questionId))
      throw new Error('Gemini Question IDs require 1–64 ASCII letters, digits, underscores or hyphens.');
    if (
      question.type === 'score' &&
      question.criteria.some((level) => level === null || (typeof level === 'string' && !level.trim()))
    )
      throw new Error('Gemini Score levels must be nonempty.');
    if (question.type === 'choice') {
      for (const key of Object.keys(question.criteria)) {
        check();
        // Count Unicode code points without allocating an array. Only internal ASCII spaces are allowed.
        if (
          !/^.{1,128}$/u.test(key) ||
          key.trim() !== key ||
          /[\p{Cc}\p{Cs}\p{White_Space}]/u.test(key.replaceAll(' ', ''))
        )
          throw new Error(
            'Gemini Choice keys require 1–128 characters. Only internal ASCII spaces are allowed as whitespace.',
          );
      }
    }
  }
}

function geminiInput(state: PreparedClassifierState, route: Route): unknown {
  // Keep structured evidence as inert text even if it resembles a provider media block.
  if (state.kind === 'json') return typeof state.value === 'string' ? state.value : JSON.stringify(state.value);
  if (route === 'openrouter') return inlineDecisionMessages(state);
  return inlineDecisionMessages(state, (part) =>
    typeof part === 'string'
      ? { type: 'text', text: part }
      : { type: 'image', mime_type: part.mediaType, data: part.dataUrl.slice(part.dataUrl.indexOf(',') + 1) },
  );
}

function geminiCriteria(question: PreparedClassifierQuestion, route: Route) {
  if (question.type === 'choice')
    return Object.fromEntries(
      Object.entries(question.criteria).map(([key, value]) => [key, value === null ? '' : text(value)]),
    );
  if (question.type === 'score') return question.criteria.map(text);
  if (question.type === 'noul' && question.criteria) {
    const yes = text(question.criteria.true);
    const no = text(question.criteria.false);
    return route === 'google' ? { true_description: yes, false_description: no } : { true: yes, false: no };
  }
  return undefined;
}

export function createGeminiDecisionRequest({ model, state, questions }: PreparedClassifierEvaluation, route: Route) {
  return {
    model,
    [route === 'google' ? 'input' : 'state']: geminiInput(state, route),
    questions: Object.fromEntries(
      questions.map((question) => {
        const instructions = question.instructionsMessages
          ? systemOneState({ state: '', stateMessages: question.instructionsMessages }).state
          : text(question.instructions);
        const criteria = geminiCriteria(question, route);
        return [
          question.questionId,
          { type: question.type, instructions, ...(criteria !== undefined && { criteria }) },
        ];
      }),
    ),
  };
}

/** The native API omits model and reports totals by modality. Keep the original body for diagnostics. */
export function normalizeGeminiDecisionResponse(body: unknown, requestedModel: string): unknown {
  if (!isRecord(body)) return undefined;
  const usage = responseField(body, 'usage');
  if (!isRecord(usage)) return undefined;
  return {
    model: Object.hasOwn(body, 'model') ? body.model : requestedModel,
    answers: responseField(body, 'answers'),
    usage: {
      input_tokens: responseField(usage, 'total_input_tokens'),
      output_tokens: responseField(usage, 'total_output_tokens'),
    },
  };
}
