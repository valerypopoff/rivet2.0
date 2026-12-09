import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ts = createRequire(import.meta.url)('typescript');
export const readinessTypeRoot = fileURLToPath(new URL('../', import.meta.url));
const configPath = path.join(readinessTypeRoot, 'tsconfig.readiness.json');
const shared = '../../deploy/studio-server/scripts/fixtures/storage-readiness.mjs';
const actor = '../../deploy/studio-server/scripts/fixtures/actor-recovery-store-readiness.mjs';
const peer = '../../deploy/studio-server/scripts/test-fixtures/readiness-peer.mjs';
const requiredRoots = [
  shared,
  actor,
  peer,
  'src/tests/helpers/storage-readiness-contract.ts',
  'src/tests/helpers/storage-readiness.types.ts',
  'src/tests/helpers/managed-storage-readiness.ts',
];
const canonical = (file) => {
  const absolute = path.resolve(file);
  return ts.sys.useCaseSensitiveFileNames ? absolute : absolute.toLowerCase();
};
const absolute = (relative) => path.resolve(readinessTypeRoot, relative);

function javascriptCheckingEnabled(source, options) {
  let enabled = options.checkJs === true;
  for (const comment of ts.getLeadingCommentRanges(source.text, 0) ?? []) {
    const directive = /^\/\/\s*@ts-(check|nocheck)\b/.exec(source.text.slice(comment.pos, comment.end));
    if (directive) enabled = directive[1] === 'check';
  }
  return enabled;
}

// This checks source bodies as roots even when .d.mts files satisfy imports.
// Test controls replace text in memory; no checkout or runtime resource is changed.
export function checkReadinessTypes(sourceOverrides = new Map()) {
  const overrides = new Map([...sourceOverrides].map(([file, text]) => [canonical(absolute(file)), text]));
  const readFile = (file) => overrides.get(canonical(file)) ?? ts.sys.readFile(file);
  const config = ts.readConfigFile(configPath, readFile);
  if (config.error) return { diagnostics: [config.error], contractErrors: [], files: [] };
  const parsed = ts.parseJsonConfigFileContent(config.config, { ...ts.sys, readFile }, readinessTypeRoot);
  const contractErrors = [];
  const roots = new Set(parsed.fileNames.map(canonical));
  if (!parsed.options.strict || !parsed.options.noEmit)
    contractErrors.push('Readiness checking must be strict and no-emit');
  if (parsed.options.noCheck) contractErrors.push('Readiness semantic checking cannot be disabled');
  for (const option of ['noImplicitAny', 'strictNullChecks', 'strictFunctionTypes'])
    if (parsed.options[option] === false) contractErrors.push(`Readiness strict option cannot be disabled: ${option}`);
  for (const relative of requiredRoots)
    if (!roots.has(canonical(absolute(relative)))) contractErrors.push(`Missing readiness source root: ${relative}`);
  if (parsed.errors.length || contractErrors.length)
    return { diagnostics: parsed.errors, contractErrors, files: [...roots] };

  const host = ts.createCompilerHost(parsed.options);
  const getSourceFile = host.getSourceFile.bind(host);
  host.getSourceFile = (file, languageVersion, ...args) => {
    const source = getSourceFile(file, languageVersion, ...args);
    const replacement = overrides.get(canonical(file));
    return source && replacement !== undefined
      ? ts.updateSourceFile(source, replacement, {
          span: { start: 0, length: source.text.length },
          newLength: replacement.length,
        })
      : source;
  };
  const program = ts.createProgram(parsed.fileNames, parsed.options, host);
  const checker = program.getTypeChecker();
  const diagnostics = [...parsed.errors, ...ts.getPreEmitDiagnostics(program)];
  for (const relative of requiredRoots) {
    const file = program.getSourceFile(absolute(relative));
    if (!roots.has(canonical(absolute(relative))) || !file)
      contractErrors.push(`Missing readiness source root: ${relative}`);
    if (
      relative.endsWith('.mjs') &&
      file &&
      (!parsed.options.allowJs || !javascriptCheckingEnabled(file, parsed.options))
    )
      contractErrors.push(`Unchecked readiness implementation: ${relative}`);
  }
  const exportedType = (source, name) => {
    const module = source && checker.getSymbolAtLocation(source);
    const symbol = module && checker.getExportsOfModule(module).find((entry) => entry.name === name);
    return symbol && checker.getTypeOfSymbolAtLocation(symbol, source);
  };
  for (const [relative, name] of [
    [shared, 'waitForFixtureStorage'],
    [peer, 'startReadinessPeer'],
    [actor, 'waitForActorRecoveryStores'],
    [actor, 'prepareActorRecoveryStores'],
    ['src/tests/helpers/managed-storage-readiness.ts', 'waitForManagedStorage'],
  ]) {
    const source = program.getSourceFile(absolute(relative));
    const type = exportedType(source, name);
    const signatures = type && checker.getSignaturesOfType(type, ts.SignatureKind.Call);
    const isAny = (value) => !!(value.flags & ts.TypeFlags.Any);
    if (
      !signatures?.length ||
      signatures.some((signature) => {
        const result = checker.getReturnTypeOfSignature(signature);
        const awaited = checker.getAwaitedType(result);
        return (
          isAny(result) ||
          (awaited && isAny(awaited)) ||
          signature.parameters.some((parameter) => isAny(checker.getTypeOfSymbolAtLocation(parameter, source)))
        );
      })
    )
      contractErrors.push(`Unchecked exported signature: ${name}`);
  }
  for (const [relative, name] of [
    [shared, 'waitForFixtureStorage'],
    [peer, 'startReadinessPeer'],
  ]) {
    const implementation = program.getSourceFile(absolute(relative));
    const declaration = program.getSourceFile(absolute(relative.replace(/\.mjs$/, '.d.mts')));
    const actual = exportedType(implementation, name),
      expected = exportedType(declaration, name);
    if (!actual || !expected) contractErrors.push(`Missing implementation/declaration export: ${name}`);
    else if (!checker.isTypeAssignableTo(actual, expected) || !checker.isTypeAssignableTo(expected, actual))
      contractErrors.push(`Implementation/declaration mismatch: ${name}`);
  }
  return { diagnostics, contractErrors, files: [...roots] };
}

export function readinessTypeFailures(result) {
  return [
    ...result.contractErrors,
    ts
      .formatDiagnosticsWithColorAndContext(result.diagnostics, {
        getCanonicalFileName: canonical,
        getCurrentDirectory: () => readinessTypeRoot,
        getNewLine: () => '\n',
      })
      .trim(),
  ].filter(Boolean);
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const result = checkReadinessTypes();
  const failures = readinessTypeFailures(result);
  if (failures.length) {
    console.error(failures.join('\n'));
    process.exitCode = 1;
  } else console.log('Readiness implementation, adapters, declarations and type controls passed.');
}
