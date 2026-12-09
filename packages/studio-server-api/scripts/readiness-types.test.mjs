import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { checkReadinessTypes, readinessTypeFailures, readinessTypeRoot } from './check-readiness-types.mjs';

const shared = '../../deploy/studio-server/scripts/fixtures/storage-readiness.mjs';
const actor = '../../deploy/studio-server/scripts/fixtures/actor-recovery-store-readiness.mjs';
const peer = '../../deploy/studio-server/scripts/test-fixtures/readiness-peer.mjs';
const read = (file) => fs.readFileSync(path.resolve(readinessTypeRoot, file), 'utf8');
const replaceText = (source, before, after, file) => {
  const start = source.indexOf(before);
  assert.ok(start >= 0, `Missing type-control target in ${file}`);
  assert.equal(source.indexOf(before, start + before.length), -1, `Ambiguous type-control target in ${file}`);
  return source.replace(before, after);
};
const replace = (file, before, after) => replaceText(read(file), before, after, file);

test('readiness source bodies and declaration consumers satisfy the same contract', { timeout: 60000 }, () => {
  assert.deepEqual(readinessTypeFailures(checkReadinessTypes()), []);
});

test(
  'type gate diagnoses the injected producer, signal, actor and peer faults at their exact locations',
  { timeout: 60000 },
  () => {
    const controls = [
      { file: shared, before: 'stream: () => socket,', after: 'stream: () => undefined,', code: 2322 },
      { file: shared, before: 'signal: AbortSignal.any([active, timeout]),', after: 'signal: undefined,', code: 2322 },
      { file: actor, before: '    timeoutMs,', after: "    timeoutMs: 'unbounded',", code: 2322 },
      {
        file: peer,
        before: 'queries.push(pending.subarray(5, length - 1).toString());',
        after: 'queries.push(1);',
        code: 2345,
      },
    ];
    const sources = new Map();
    for (const { file, before, after } of controls)
      sources.set(file, replaceText(sources.get(file) ?? read(file), before, after, file));
    const result = checkReadinessTypes(sources);
    for (const { file, after, code } of controls) {
      const target = path.resolve(readinessTypeRoot, file).replaceAll('\\', '/').toLowerCase();
      const needle = after.trim();
      const start = sources.get(file).indexOf(needle);
      assert.ok(start >= 0);
      assert.equal(sources.get(file).indexOf(needle, start + needle.length), -1);
      assert.ok(
        result.diagnostics.some(
          (error) =>
            error.file?.fileName.replaceAll('\\', '/').toLowerCase() === target &&
            error.code === code &&
            error.start >= start &&
            error.start < start + needle.length,
        ),
        `Expected TS${code} at the injected fault in ${file}: ${needle}\n${readinessTypeFailures(result).join('\n')}`,
      );
    }
  },
);

test(
  'declarations cannot hide an absent export, unchecked return or disabled JavaScript checking',
  { timeout: 60000 },
  () => {
    const result = checkReadinessTypes(
      new Map([
        [
          shared,
          replace(
            shared,
            'export async function waitForFixtureStorage(',
            'export async function missingImplementation(',
          ),
        ],
        [actor, replace(actor, '@returns {Promise<void>}', '@returns {Promise<any>}')],
        [peer, replace(peer, '// @ts-check', '// @ts-nocheck')],
      ]),
    );
    assert.ok(result.contractErrors.includes('Missing implementation/declaration export: waitForFixtureStorage'));
    assert.ok(result.contractErrors.includes('Unchecked exported signature: waitForActorRecoveryStores'));
    assert.ok(result.contractErrors.includes(`Unchecked readiness implementation: ${peer}`));
  },
);

test('type gate refuses a configuration that omits the producer root', { timeout: 60000 }, () => {
  const config = JSON.parse(read('tsconfig.readiness.json'));
  config.files = config.files.filter((file) => file !== peer);
  const result = checkReadinessTypes(new Map([['tsconfig.readiness.json', JSON.stringify(config)]]));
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
    const config = JSON.parse(read('tsconfig.readiness.json'));
    config.compilerOptions[option] = value;
    const result = checkReadinessTypes(new Map([['tsconfig.readiness.json', JSON.stringify(config)]]));
    assert.ok(result.contractErrors.includes(expected), `${option} must not produce a successful type gate`);
  }
});
