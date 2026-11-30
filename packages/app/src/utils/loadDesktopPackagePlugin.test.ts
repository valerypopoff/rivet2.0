import assert from 'node:assert/strict';
import { posix } from 'node:path';
import test from 'node:test';
import { loadDesktopPackagePlugin } from './loadDesktopPackagePlugin.js';

for (const failure of ['metadata', 'tarball status', 'tarball transport', 'success'] as const) {
  const name =
    failure === 'success'
      ? 'a successful desktop plugin download replaces and initializes the installed copy'
      : `a ${failure} failure leaves the installed desktop plugin intact`;
  test(name, async () => {
    const previousWindow = globalThis.window;
    const removals: string[] = [];
    const writes: string[] = [];
    const events: string[] = [];
    let installed = false;
    const responses = new Map<number, { status: number; body: number[]; read: boolean }>();
    globalThis.window = {
      __TAURI_INTERNALS__: {
        invoke: async (
          command: string,
          args: { path?: string; paths?: string[]; rid?: number },
          options?: { headers: Record<string, string> },
        ) => {
          switch (command) {
            case 'plugin:path|resolve_directory':
              return '/data';
            case 'plugin:path|join':
              return posix.join(...args.paths!);
            case 'plugin:fs|exists':
              return !args.path!.endsWith('/.git');
            case 'plugin:fs|read_text_file':
              return new TextEncoder().encode(
                args.path!.endsWith('/package.json')
                  ? JSON.stringify({
                      version: installed ? '2.0.0' : '1.0.0',
                      main: 'rivet.js',
                      rivet: { skipInstall: true },
                    })
                  : args.path!.endsWith('/rivet.js')
                    ? 'export default () => ({ id: "fixture-plugin" })'
                    : 'latest',
              );
            case 'plugin:fs|remove':
              events.push('remove');
              removals.push(args.path!);
              return;
            case 'plugin:fs|mkdir':
              return;
            case 'plugin:fs|write_file':
            case 'plugin:fs|write_text_file':
              writes.push(options!.headers.path!);
              return;
            case 'extract_package_plugin_tarball':
              if (failure !== 'success') throw new Error('Failed download reached archive extraction');
              installed = true;
              return;
            case 'plugin:http|fetch': {
              const request = JSON.parse(decodeURIComponent(options!.headers['client-config']!));
              const metadata = request.url.startsWith('https://registry.npmjs.org/');
              if (!metadata && failure === 'tarball transport') throw new Error('Connection closed');
              const status = metadata ? (failure === 'metadata' ? 503 : 200) : failure === 'success' ? 200 : 503;
              if (!metadata) events.push('download');
              const body =
                metadata && status === 200
                  ? '{"version":"2.0.0","dist":{"tarball":"https://example.test/plugin.tgz"}}'
                  : 'Service unavailable';
              const id = responses.size + 1;
              responses.set(id, { status, body: Array.from(new TextEncoder().encode(body)), read: false });
              return id;
            }
            case 'plugin:http|fetch_send':
              return {
                status: responses.get(args.rid!)!.status,
                statusText: '',
                url: 'https://example.test/plugin.tgz',
                headers: [],
                rid: args.rid,
              };
            case 'plugin:http|fetch_read_body': {
              const response = responses.get(args.rid!)!;
              if (response.read) return [1];
              response.read = true;
              return [...response.body, 0];
            }
            default:
              assert.fail(`Unexpected native command: ${command}`);
          }
        },
      },
    } as unknown as typeof window;
    try {
      const load = () =>
        loadDesktopPackagePlugin(
          { id: 'fixture-plugin', type: 'package', package: 'fixture-plugin', tag: 'latest' },
          () => {},
        );
      if (failure === 'success') {
        assert.equal((await load()).id, 'fixture-plugin');
        assert.deepEqual(events, ['download', 'remove']);
        assert.equal(removals.length, 1);
        assert.equal(writes.length, 2);
      } else {
        const expectedError =
          failure === 'metadata'
            ? /Error loading plugin from NPM/
            : failure === 'tarball status'
              ? /HTTP 503/
              : /Connection closed/;
        await assert.rejects(load(), expectedError);
        assert.deepEqual(removals, [], 'a failed download must not remove the installed plugin');
        assert.deepEqual(writes, [], 'a failed download must not write an archive');
      }
    } finally {
      globalThis.window = previousWindow;
    }
  });
}
