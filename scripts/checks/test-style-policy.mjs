import ts from 'typescript';
import { posix as path } from 'node:path';

export const isTestFile = (file) => /\.(?:test|spec)\.(?:[cm]?[jt]sx?)$/.test(file);
export const isTestSupport = (file) =>
  /\.[cm]?[jt]sx?$/.test(file) &&
  (/\/(?:helpers|test-fixtures|fixtures)\//.test(file) ||
    /(?:fixture|testUtils|test-utils|helper)[^/]*\.[cm]?[jt]sx?$/.test(file));
const readNames = new Set(['readFile', 'readFileSync']);
const testNames = new Set(['test', 'it', 'describe', 'suite', 'context']);
const property = (node) =>
  !node
    ? undefined
    : ts.isPropertyAccessExpression(node)
      ? node.name.text
      : ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression)
        ? node.argumentExpression.text
        : undefined;
const baseIsTest = (node) =>
  ts.isIdentifier(node)
    ? testNames.has(node.text)
    : (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) &&
      (testNames.has(property(node)) || baseIsTest(node.expression));

export function inspectTestSource(file, contents) {
  const source = ts.createSourceFile(file, contents, ts.ScriptTarget.Latest, true);
  const aliases = new Set(readNames),
    imports = [],
    reads = [],
    focused = [],
    skipped = [];
  let fixtureRead = false;
  const collect = (node) => {
    for (const range of ts.getLeadingCommentRanges(contents, node.getFullStart()) ?? []) {
      if (/^\/\/\s*test-style:\s*fixture-read:\s*\S.+$/.test(contents.slice(range.pos, range.end))) fixtureRead = true;
    }
    if (ts.isImportDeclaration(node) && ts.isStringLiteralLike(node.moduleSpecifier)) {
      const clause = node.importClause;
      const bindings = clause?.namedBindings;
      const onlyTypes =
        clause?.isTypeOnly ||
        (!clause?.name &&
          bindings &&
          ts.isNamedImports(bindings) &&
          bindings.elements.length > 0 &&
          bindings.elements.every((entry) => entry.isTypeOnly));
      if (!onlyTypes) imports.push(node.moduleSpecifier.text);
      if (/^(?:node:)?fs(?:\/promises)?$/.test(node.moduleSpecifier.text)) {
        const bindings = node.importClause?.namedBindings;
        if (bindings && ts.isNamedImports(bindings))
          for (const entry of bindings.elements) {
            if (readNames.has(entry.propertyName?.text ?? entry.name.text)) aliases.add(entry.name.text);
          }
      }
    }
    if (
      ts.isExportDeclaration(node) &&
      !node.isTypeOnly &&
      node.moduleSpecifier &&
      ts.isStringLiteralLike(node.moduleSpecifier)
    ) {
      const bindings = node.exportClause;
      if (!bindings || !ts.isNamedExports(bindings) || bindings.elements.some((entry) => !entry.isTypeOnly)) {
        imports.push(node.moduleSpecifier.text);
      }
    }
    if (ts.isVariableDeclaration(node) && node.initializer) {
      if (
        ts.isIdentifier(node.name) &&
        (readNames.has(property(node.initializer)) ||
          (ts.isIdentifier(node.initializer) && aliases.has(node.initializer.text)))
      )
        aliases.add(node.name.text);
      if (ts.isObjectBindingPattern(node.name))
        for (const entry of node.name.elements) {
          if (ts.isIdentifier(entry.name) && readNames.has(entry.propertyName?.text ?? entry.name.text))
            aliases.add(entry.name.text);
        }
    }
    ts.forEachChild(node, collect);
  };
  collect(source);
  const visit = (node) => {
    const name = property(node);
    if (name && baseIsTest(node.expression)) {
      if (name === 'only') focused.push(node.getStart(source));
      if (name === 'skip') skipped.push(node.getStart(source));
    }
    if (
      ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) && node.expression.text === 'require')) &&
      node.arguments[0] &&
      ts.isStringLiteralLike(node.arguments[0])
    )
      imports.push(node.arguments[0].text);
    if (
      ts.isCallExpression(node) &&
      (readNames.has(property(node.expression)) ||
        (ts.isIdentifier(node.expression) && aliases.has(node.expression.text)))
    ) {
      const literals = [];
      const strings = (child) => {
        if (ts.isStringLiteralLike(child)) literals.push(child.text.replaceAll('\\', '/'));
        ts.forEachChild(child, strings);
      };
      if (node.arguments[0]) strings(node.arguments[0]);
      const implementation = literals.some(
        (value) =>
          !/(?:^|\/)(?:dist|node_modules)\//.test(value) &&
          !/(?:^|\/)(?:fixtures|test-fixtures)\//.test(value) &&
          /\.(?:[cm]?[jt]sx?|css)$/.test(value) &&
          /^(?:\.\.?\/)|(?:^|\/)(?:src|packages|deploy|scripts)\//.test(value),
      );
      reads.push({ position: node.getStart(source), implementation });
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return { imports, reads, focused, skipped, fixtureRead };
}

// Legacy indirect readers already used by these tests. This freezes consumers,
// not a permission for a new test to hide source inspection in the helper.
const legacyReader = 'packages/studio-server-api/src/tests/helpers/repo-contract-helpers.ts';
const legacyConsumers = new Set([
  'packages/studio-server-api/src/tests/browser-storage-deployment-contract.test.ts',
  'packages/studio-server-api/src/tests/kubernetes-contract.test.ts',
  'packages/studio-server-api/src/tests/kubernetes-local-services.test.ts',
  'packages/studio-server-api/src/tests/hosted-editor-seams.test.ts',
  'packages/studio-server-api/src/tests/proxy-image-contract.test.ts',
  'packages/studio-server-api/src/tests/workflow-storage-config.test.ts',
]);

export function reviewTestSources(sources, allowlist = new Set()) {
  const parsed = new Map([...sources].map(([file, contents]) => [file, inspectTestSource(file, contents)]));
  const focused = [],
    skipped = [],
    sourceReading = [],
    violations = [];
  const resolve = (file, specifier) => {
    if (!specifier.startsWith('.')) return;
    const base = path.normalize(path.join(path.dirname(file), specifier));
    return [
      base,
      base.replace(/\.[cm]?js$/, '.ts'),
      base.replace(/\.mjs$/, '.mts'),
      base.replace(/\.cjs$/, '.cts'),
      base.replace(/\.jsx$/, '.tsx'),
      ...['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs'].flatMap((extension) => [
        base + extension,
        base + '/index' + extension,
      ]),
    ].find((value) => parsed.has(value));
  };
  for (const [root, info] of parsed) {
    if (!isTestFile(root)) continue;
    if (info.focused.length) focused.push(root);
    if (info.skipped.length) skipped.push(root);
    const seen = new Set();
    const walk = (file) => {
      if (seen.has(file)) return;
      seen.add(file);
      const entry = parsed.get(file);
      if (file !== root && entry.focused.length) focused.push(`${root} -> ${file}`);
      if (file !== root && entry.skipped.length) skipped.push(`${root} -> ${file}`);
      const fixture = entry.fixtureRead;
      const legacy = (file === root && allowlist.has(root)) || (file === legacyReader && legacyConsumers.has(root));
      if (
        entry.reads.length &&
        (!fixture || entry.reads.some((read) => read.implementation) || file === legacyReader)
      ) {
        if (file === root) sourceReading.push(root);
        if (!legacy) violations.push(file === root ? root : `${root} -> ${file}`);
      }
      for (const imported of entry.imports) {
        const child = resolve(file, imported);
        if (child && isTestSupport(child)) walk(child);
      }
    };
    walk(root);
  }
  return {
    focused,
    skipped,
    sourceReading: [...new Set(sourceReading)],
    violations: [...new Set(violations)],
    stale: [...allowlist].filter((file) => !sourceReading.includes(file)),
  };
}
