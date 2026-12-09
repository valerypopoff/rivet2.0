import assert from 'node:assert/strict';
import test from 'node:test';
import { inspectTestSource, reviewTestSources } from './test-style-policy.mjs';

test('source strings and comments are not executed file reads or focused tests', () => {
  const result = inspectTestSource(
    'x.test.mjs',
    `const example = "readFileSync('src/live.ts'); test.only('x')";
// readFile('src/live.ts'); test.only('x')
`,
  );
  assert.equal(result.reads.length, 0);
  assert.equal(result.focused.length, 0);
});

test('annotated fixture code may be packaged as input without permitting implementation inspection', () => {
  const prefix = '// test-style: fixture-read: Copy the owned driver fixture into a test bundle\n';
  const sources = new Map([['x.test.mjs', prefix + "readFileSync('deploy/server/fixtures/driver.mjs')"]]);
  assert.deepEqual(reviewTestSources(sources).violations, []);
  sources.set('x.test.mjs', prefix + "readFileSync('deploy/server/lib/driver.mjs')");
  assert.deepEqual(reviewTestSources(sources).violations, ['x.test.mjs']);
});

for (const read of [
  "import { readFileSync as load } from 'node:fs'; load('src/live.ts')",
  "import fs from 'node:fs'; fs['readFileSync']('src/live.ts')",
  "const {readFile: load} = require('node:fs/promises'); load('src/live.ts')",
  "import fs from 'node:fs'; const load = fs.readFileSync; load('src/live.ts')",
])
  test(`implementation reads cannot be concealed by aliases: ${read}`, () => {
    const sources = new Map([['x.test.mjs', '// test-style: fixture-read: permitted fixture\n' + read]]);
    assert.deepEqual(reviewTestSources(sources).violations, ['x.test.mjs']);
  });

test('an actual fixture annotation permits data reads but not a second implementation read', () => {
  const good = "// test-style: fixture-read: owned serialized fixture\nreadFileSync('fixture.json');";
  assert.deepEqual(reviewTestSources(new Map([['x.test.mjs', good]])).violations, []);
  assert.deepEqual(reviewTestSources(new Map([['x.test.mjs', good + "readFileSync('src/live.ts');"]])).violations, [
    'x.test.mjs',
  ]);
  assert.equal(
    inspectTestSource('x.test.mjs', "const fake = '// test-style: fixture-read: fake'; readFileSync(name);")
      .fixtureRead,
    false,
  );
});

test('moving the read into a test helper still fails and names the importing test', () => {
  for (const imported of [
    "import './helpers/reader.mjs';",
    "await import('./helpers/reader.mjs');",
    "import './helpers/reader';",
  ]) {
    const sources = new Map([
      ['tests/x.test.mjs', imported],
      [
        'tests/helpers/reader.mjs',
        "// test-style: fixture-read: cannot grant implementation access\nimport fs from 'node:fs'; export const source = fs.readFileSync('src/live.ts');",
      ],
    ]);
    assert.deepEqual(reviewTestSources(sources).violations, ['tests/x.test.mjs -> tests/helpers/reader.mjs']);
  }
});

test('a root fixture annotation does not authorize unannotated helper reads', () => {
  const sources = new Map([
    ['tests/x.test.ts', "// test-style: fixture-read: owned data in this test\nimport './helpers/reader.js';"],
    ['tests/helpers/reader.ts', 'export const read = path => readFileSync(path);'],
  ]);
  assert.deepEqual(reviewTestSources(sources).violations, ['tests/x.test.ts -> tests/helpers/reader.ts']);
});

test('a legacy test allowance does not extend to a new helper', () => {
  const sources = new Map([
    ['tests/old.test.ts', "readFileSync('src/old.ts'); import './helpers/new.js';"],
    ['tests/helpers/new.ts', "readFileSync('src/new.ts');"],
  ]);
  assert.deepEqual(reviewTestSources(sources, new Set(['tests/old.test.ts'])).violations, [
    'tests/old.test.ts -> tests/helpers/new.ts',
  ]);
});

test('computed focused tests are detected while harmless string examples are ignored', () => {
  assert.equal(inspectTestSource('x.test.ts', "test['only']('x', () => {});").focused.length, 1);
  const nested = reviewTestSources(
    new Map([
      ['tests/x.test.ts', "import './helpers/cases.ts';"],
      ['tests/helpers/cases.ts', "test['only']('x', () => {});"],
    ]),
  );
  assert.equal(nested.focused.length, 1);
});

test('type-only helper references do not execute filesystem reads', () => {
  const sources = new Map([
    ['tests/x.test.ts', "import { type Input } from './helpers/input.js';"],
    ['tests/helpers/input.ts', "export const value = readFileSync('src/live.ts'); export type Input = string;"],
  ]);
  assert.deepEqual(reviewTestSources(sources).violations, []);
});

test('a helper barrel cannot hide an implementation read', () => {
  const sources = new Map([
    ['tests/x.test.ts', "import './helpers/index.js';"],
    ['tests/helpers/index.ts', "export { source } from './reader.js';"],
    ['tests/helpers/reader.ts', "export const source = readFileSync('src/live.ts');"],
  ]);
  assert.deepEqual(reviewTestSources(sources).violations, ['tests/x.test.ts -> tests/helpers/reader.ts']);
});

test('migration allowances stay explicit and stale allowances fail', () => {
  const sources = new Map([
    ['old.test.ts', "readFileSync('src/old.ts')"],
    ['new.test.ts', "readFileSync('src/new.ts')"],
  ]);
  const report = reviewTestSources(sources, new Set(['old.test.ts', 'deleted.test.ts']));
  assert.deepEqual(report.violations, ['new.test.ts']);
  assert.deepEqual(report.stale, ['deleted.test.ts']);
});

test('the legacy shared reader cannot acquire a new test consumer', () => {
  const helper = 'packages/studio-server-api/src/tests/helpers/repo-contract-helpers.ts';
  const sources = new Map([
    [
      'packages/studio-server-api/src/tests/new.test.ts',
      "// test-style: fixture-read: not an authorization for the legacy reader\nimport './helpers/repo-contract-helpers.js';",
    ],
    [helper, 'export const read = path => readFileSync(path);'],
  ]);
  assert.equal(reviewTestSources(sources).violations.length, 1);
});
