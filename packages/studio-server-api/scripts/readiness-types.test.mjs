import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { checkReadinessTypes, readinessTypeFailures, readinessTypeRoot } from './check-readiness-types.mjs';
import { readinessTypeFixture, shared, actor, peer } from './readiness-type-fixtures.mjs';

const checkInputs = (inputs) => checkReadinessTypes(inputs, { isolated: true });

test('readiness source bodies and declaration consumers satisfy the same contract', { timeout: 60000 }, () => {
  assert.deepEqual(readinessTypeFailures(checkReadinessTypes()), []);
});

test('owned compiler inputs satisfy the same gate before fault injection', () => {
  assert.deepEqual(readinessTypeFailures(checkInputs(readinessTypeFixture().inputs())), []);
});

test('owned compiler inputs tolerate layout changes and cannot silently fall back to repository files', () => {
  const fixture = readinessTypeFixture();
  for (const [file, source] of fixture.sources) fixture.sources.set(file, '// fixture layout variation\n\n' + source);
  assert.deepEqual(readinessTypeFailures(checkInputs(fixture.inputs())), []);
  fixture.sources.delete(shared);
  assert.throws(() => fixture.inputs(), /Missing owned compiler input/);
});

test('virtual compiler imports cannot fall back to existing repository implementations', () => {
  const fixture = readinessTypeFixture();
  const adapter = 'src/tests/helpers/managed-storage-readiness.ts';
  fixture.sources.set(
    adapter,
    fixture.sources.get(adapter) +
      '\nimport { createDeferred } from "./managed-backend-harness.js"; void createDeferred;',
  );
  const result = checkInputs(fixture.inputs());
  assert.ok(
    result.diagnostics.some(
      (error) => error.code === 2307 && error.file?.fileName.replaceAll('\\', '/').endsWith(adapter),
    ),
  );
  assert.throws(() => readinessTypeFixture('mistyped-fault'), /Unknown readiness type fault/);
});

for (const [fault, file, code, expression] of [
  ['factory', shared, 2322, 'const config'],
  ['signal', shared, 2322, 'const cancellation'],
  ['actor', actor, 2322, 'const timeout'],
  ['peer', peer, 2345, '1'],
])
  test(`type gate diagnoses the owned ${fault} fault at its expression`, () => {
    const fixture = readinessTypeFixture(fault);
    const result = checkInputs(fixture.inputs());
    const target = path.resolve(readinessTypeRoot, file).replaceAll('\\', '/').toLowerCase();
    const source = fixture.sources.get(file);
    const start = source.indexOf(expression);
    assert.ok(start >= 0);
    assert.ok(
      result.diagnostics.some(
        (error) =>
          error.code === code &&
          error.file?.fileName.replaceAll('\\', '/').toLowerCase() === target &&
          error.start >= start &&
          error.start < source.indexOf('\n', start),
      ),
      readinessTypeFailures(result).join('\n'),
    );
  });

for (const [fault, expected] of [
  ['export', 'Missing implementation/declaration export: waitForFixtureStorage'],
  ['return', 'Unchecked exported signature: waitForActorRecoveryStores'],
  ['unchecked', `Unchecked readiness implementation: ${peer}`],
])
  test(`owned ${fault} input cannot hide a contract failure`, () => {
    const result = checkInputs(readinessTypeFixture(fault).inputs());
    assert.ok(result.contractErrors.includes(expected), readinessTypeFailures(result).join('\n'));
  });

test('type gate refuses a configuration that omits the producer root', () => {
  const fixture = readinessTypeFixture();
  fixture.config.files = fixture.config.files.filter((file) => file !== peer);
  const result = checkInputs(fixture.inputs());
  assert.ok(result.contractErrors.includes(`Missing readiness source root: ${peer}`));
});

test('type gate rejects semantic, strict-mode and emit bypasses before constructing a program', () => {
  for (const [option, value, expected] of [
    ['noCheck', true, 'Readiness semantic checking cannot be disabled'],
    ['strict', false, 'Readiness checking must be strict and no-emit'],
    ['noEmit', false, 'Readiness checking must be strict and no-emit'],
    ['noImplicitAny', false, 'Readiness strict option cannot be disabled: noImplicitAny'],
    ['strictNullChecks', false, 'Readiness strict option cannot be disabled: strictNullChecks'],
    ['strictFunctionTypes', false, 'Readiness strict option cannot be disabled: strictFunctionTypes'],
  ]) {
    const fixture = readinessTypeFixture();
    fixture.config.compilerOptions[option] = value;
    assert.ok(checkInputs(fixture.inputs()).contractErrors.includes(expected));
  }
});
