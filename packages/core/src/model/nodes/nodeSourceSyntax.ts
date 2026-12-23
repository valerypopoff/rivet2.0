import { parse } from 'acorn';
import { analyzeCodeOutputs } from './codeOutputInference.js';
import { JS_LIST_CALLBACK_LOCAL_NAMES } from './jsListCallbackHelpers.js';
import { buildJsValueInterpolatedSource, getJsValueInterpolationRuntimeContext } from './jsValueInterpolation.js';

/** Parse the authored source in its execution context without loading a runner or evaluating it. */
export function hasValidNodeSourceSyntax(
  type: 'codeNew' | 'code' | 'expression' | 'jsMap' | 'jsFilter',
  source: string,
): boolean {
  if (type === 'codeNew') return analyzeCodeOutputs(source).valid;
  try {
    const list = type === 'jsMap' || type === 'jsFilter';
    const options = list ? { localIdentifiers: JS_LIST_CALLBACK_LOCAL_NAMES } : {};
    const body =
      type === 'code'
        ? source
        : buildJsValueInterpolatedSource(
            source,
            getJsValueInterpolationRuntimeContext(source, '__syntaxInputs', options),
            options,
          );
    const wrapper = list ? 'function callback(item, index, array)' : 'async function run()';
    const tree = parse(`${wrapper} {\n${type === 'expression' ? `return (${body});` : body}\n}`, {
      ecmaVersion: 'latest',
    });
    const fn = tree.body[0];
    return (
      tree.body.length === 1 &&
      fn?.type === 'FunctionDeclaration' &&
      (type !== 'expression' || fn.body.body.length === 1)
    );
  } catch {
    return false;
  }
}
