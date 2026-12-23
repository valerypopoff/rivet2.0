import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

// Only classic npm init uses init-package-json and its promzard evaluator.
// Keep the command registered for help and for npm init <initializer>.
const root = '/usr/local/lib/node_modules/npm';
const command = path.join(root, 'lib/commands/init.js');
const packages = [
  [root, 'npm', '11.21.1'],
  [path.join(root, 'node_modules/init-package-json'), 'init-package-json', '8.2.5'],
  [path.join(root, 'node_modules/promzard'), 'promzard', '3.0.1'],
];
for (const [directory, name, version] of packages) {
  assert.equal(await fs.realpath(directory), directory);
  const manifest = JSON.parse(await fs.readFile(path.join(directory, 'package.json'), 'utf8'));
  assert.equal(manifest.name, name);
  assert.equal(manifest.version, version, `Review changed ${name} before removing npm templates`);
}
assert.equal(await fs.realpath(command), command);
const source = await fs.readFile(command, 'utf8');
assert.equal(
  createHash('sha256').update(source).digest('hex'),
  '8f757b29f436c3a08fa935a2eb74ed6ffaba9c5b5d9b5fb4b1cb9aba6c3e8757',
  'Review changed npm init implementation',
);
const start = source.indexOf('  async template (');
const end = source.indexOf('  async setWorkspace (');
assert.ok(start > 0 && end > start);
const updated =
  source.slice(0, start).replace("const initJson = require('init-package-json')\n", '') +
  "  async template () {\n    throw new Error('Classic npm init is disabled in Rivet runtime images')\n  }\n\n" +
  source.slice(end);
assert.ok(!updated.includes('initJson'));
await fs.writeFile(command, updated);
for (const [directory] of packages.slice(1)) {
  await fs.rm(directory, { recursive: true });
}
