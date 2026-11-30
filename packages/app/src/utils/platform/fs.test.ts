import assert from 'node:assert/strict';
import { posix } from 'node:path';
import test from 'node:test';
import { nativeReadDir, nativeReadTextFile, nativeWriteFile } from './fs.js';

test('native filesystem keeps recursive tree paths and does not traverse directory symlinks', async () => {
  const previousWindow = globalThis.window;
  const reads: string[] = [];
  globalThis.window = {
    __TAURI_INTERNALS__: {
      plugins: { path: { sep: '/' } },
      invoke: async (command: string, args: { paths?: string[]; path?: string }) => {
        if (command === 'plugin:path|resolve') return posix.resolve(...args.paths!);
        assert.equal(command, 'plugin:fs|read_dir');
        reads.push(args.path!);
        return args.path === '/project'
          ? [
              { name: 'graph.rivet-project', isDirectory: false },
              { name: 'nested', isDirectory: true, isSymlink: false },
              { name: 'loop', isDirectory: true, isSymlink: true },
            ]
          : [{ name: 'child.rivet-project', isDirectory: false }];
      },
    },
  } as unknown as typeof window;
  try {
    assert.deepEqual(await nativeReadDir('/project', { recursive: true }), [
      { name: 'graph.rivet-project', path: '/project/graph.rivet-project' },
      {
        name: 'nested',
        path: '/project/nested',
        children: [{ name: 'child.rivet-project', path: '/project/nested/child.rivet-project' }],
      },
      { name: 'loop', path: '/project/loop', children: [] },
    ]);
    assert.deepEqual(reads, ['/project', '/project/nested']);
    reads.length = 0;
    const shallow = await nativeReadDir('/project');
    assert.deepEqual(reads, ['/project']);
    assert.deepEqual(shallow[1]?.children, []);
  } finally {
    globalThis.window = previousWindow;
  }
});

test('native filesystem translates legacy base directories and object writes without changing bytes', async () => {
  const previousWindow = globalThis.window;
  const calls: { command: string; args: unknown; options: unknown }[] = [];
  globalThis.window = {
    __TAURI_INTERNALS__: {
      invoke: async (command: string, args: unknown, options: unknown) => {
        calls.push({ command, args, options });
        return new TextEncoder().encode('saved value');
      },
    },
  } as unknown as typeof window;
  try {
    assert.equal(await nativeReadTextFile('settings.json', { dir: 'AppData' }), 'saved value');
    assert.deepEqual(calls[0], {
      command: 'plugin:fs|read_text_file',
      args: { path: 'settings.json', options: { baseDir: 14 } },
      options: undefined,
    });
    await nativeWriteFile({ path: '/project/é.rivet-project', contents: 'saved value' });
    assert.equal(calls[1]?.command, 'plugin:fs|write_text_file');
    assert.deepEqual(calls[1]?.args, new TextEncoder().encode('saved value'));
    assert.deepEqual(calls[1]?.options, {
      headers: { path: encodeURIComponent('/project/é.rivet-project'), options: '{}' },
    });
    await assert.rejects(nativeReadTextFile('settings.json', { dir: 'UnknownDirectory' }), /Unsupported filesystem/);
    assert.equal(calls.length, 2);
  } finally {
    globalThis.window = previousWindow;
  }
});

test('native directory reads retain packaged resource path resolution', async () => {
  const previousWindow = globalThis.window;
  const calls: string[] = [];
  globalThis.window = {
    __TAURI_INTERNALS__: {
      plugins: { path: { sep: '/' } },
      invoke: async (command: string, args: { path?: string; directory?: number }) => {
        calls.push(command);
        if (command === 'plugin:path|resolve_directory') {
          assert.equal(args.directory, 11);
          assert.equal(args.path, '../assets');
          return '/installed/resources/_up_/assets';
        }
        assert.equal(command, 'plugin:fs|read_dir');
        assert.equal(args.path, '/installed/resources/_up_/assets');
        return [];
      },
    },
  } as unknown as typeof window;
  try {
    assert.deepEqual(await nativeReadDir('../assets', { dir: 'Resource' }), []);
    assert.deepEqual(calls, ['plugin:path|resolve_directory', 'plugin:fs|read_dir']);
  } finally {
    globalThis.window = previousWindow;
  }
});
