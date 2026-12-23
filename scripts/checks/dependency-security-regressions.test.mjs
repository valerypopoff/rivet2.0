import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { dirname, join } from 'node:path';
import fs from 'node:fs/promises';
import os from 'node:os';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';

test('the reviewed build glob packages stay outside execution dependency paths', () => {
  execFileSync(process.execPath, [fileURLToPath(new URL('./check-runtime-glob-scope.mjs', import.meta.url))], {
    timeout: 15_000,
    stdio: 'pipe',
  });
});

// Resolve through the actual consumer, not a coincidentally patched root copy.
const apiRequire = createRequire(new URL('../../packages/studio-server-api/package.json', import.meta.url));
const expressRequire = createRequire(apiRequire.resolve('express'));
const proxyaddr = expressRequire('proxy-addr');
const webRequire = createRequire(new URL('../../packages/studio-server-web/package.json', import.meta.url));
const concurrentlyRequire = createRequire(webRequire.resolve('concurrently'));
const shellQuote = concurrentlyRequire('shell-quote');
const docsRequire = createRequire(new URL('../../packages/docs/package.json', import.meta.url));
const docsCoreRequire = createRequire(docsRequire.resolve('@docusaurus/core/package.json'));
const webpackRequire = createRequire(docsCoreRequire.resolve('webpack-dev-server/package.json'));

test('docs search and blog selectors work with the patched DOM utilities', () => {
  const preset = createRequire(docsRequire.resolve('@docusaurus/preset-classic'));
  for (const plugin of [
    docsRequire.resolve('@easyops-cn/docusaurus-search-local'),
    preset.resolve('@docusaurus/plugin-content-blog'),
  ]) {
    const { load } = createRequire(plugin)('cheerio');
    const $ = load('<article><p>One &amp; two</p><p>Three</p></article>');
    assert.equal($('article').find('p:first-child').text(), 'One & two');
  }
});

test('ESLint resolves patched cross-spawn and preserves literal Windows batch arguments', async (t) => {
  const rootRequire = createRequire(new URL('../../package.json', import.meta.url));
  const eslintRequire = createRequire(rootRequire.resolve('eslint/package.json'));
  const [major, minor] = eslintRequire('cross-spawn/package.json').version.split('.').map(Number);
  assert.equal(major, 7);
  assert.ok(minor >= 1, 'cross-spawn must include the Windows batch-argument injection fix');
  if (process.platform !== 'win32') return;

  const directory = await fs.mkdtemp(join(os.tmpdir(), 'rivet-cross-spawn-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const batch = join(directory, 'argument probe.cmd');
  await fs.writeFile(join(directory, 'probe.cjs'), 'process.stdout.write(JSON.stringify(process.argv.slice(2)));');
  await fs.writeFile(batch, `@echo off\r\n"${process.execPath}" "%~dp0probe.cjs" %*\r\n`);
  const args = ['space and "quotes"', '" & echo unexpected-command & "', '%RIVET_SPAWN_PROBE%', '!RIVET_SPAWN_PROBE!'];
  const result = eslintRequire('cross-spawn').sync(batch, args, {
    encoding: 'utf8',
    timeout: 5000,
    windowsHide: true,
    env: { ...process.env, RIVET_SPAWN_PROBE: 'must-not-expand' },
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), args);
});

test('documentation middleware cannot escape a non-slash-terminated asset prefix', { timeout: 20_000 }, async (t) => {
  const root = await fs.mkdtemp(join(os.tmpdir(), 'rivet-webpack-security-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.writeFile(join(root, 'entry.js'), 'module.exports = 42;');
  const webpack = webpackRequire('webpack');
  const middleware = webpackRequire('webpack-dev-middleware');
  const compiler = webpack({
    mode: 'none',
    entry: join(root, 'entry.js'),
    output: { path: join(root, 'dist'), filename: 'bundle.js' },
  });
  const handler = middleware(compiler, { publicPath: '/assets', stats: false });
  t.after(() => new Promise((resolve, reject) => handler.close((error) => (error ? reject(error) : resolve()))));
  await new Promise((resolve) => handler.waitUntilValid(resolve));
  assert.equal(handler.getFilenameFromUrl('/assets/bundle.js'), join(root, 'dist', 'bundle.js'));
  for (const url of ['/assets../secret', '/assets%2e%2e/secret', '/assets-other/secret'])
    assert.equal(handler.getFilenameFromUrl(url), undefined, url);
});

test(
  'redirects strip cross-realm, array and literal-metacharacter credential headers only across hosts',
  { timeout: 15_000 },
  async (t) => {
    const gentraceRequire = createRequire(webRequire.resolve('@gentrace/core'));
    const axiosRequire = createRequire(gentraceRequire.resolve('axios'));
    const redirects = axiosRequire('follow-redirects');
    const server = createServer((req, res) => {
      if (req.url === '/cross-host' || req.url === '/same-origin') {
        const location = req.url === '/cross-host' ? `http://127.0.0.1:${server.address().port}/` : '/';
        res.writeHead(302, { location });
        res.end();
      } else {
        res.end(JSON.stringify(req.headers));
      }
    });
    // Register cleanup before setup can fail; a broken fixture must not hold CI open.
    t.after(async () => {
      if (!server.listening) return;
      server.closeAllConnections();
      await new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const credentials = {
      Authorization: 'Bearer fixture-only',
      Cookie: 'session=fixture-only',
      'Proxy-Authorization': 'Basic fixture-only',
      'X-Api^Key': 'caret-secret',
      'X-Token|Secret': 'pipe-secret',
    };
    const ordinary = { 'X-Public': 'kept', 'X-ApiKey': 'no-caret', 'X-Token': 'prefix-only', Secret: 'suffix-only' };
    const allHeaders = { ...credentials, ...ordinary };
    const sameRealm = ['X-Api^Key', 'X-Token|Secret'];
    const crossRealm = runInNewContext("['X-Api^Key', 'X-Token|Secret']");
    assert.equal(Array.isArray(crossRealm), true);
    assert.equal(crossRealm instanceof Array, false);
    const request = (path, headers, sensitiveHeaders) =>
      new Promise((resolve, reject) => {
        const req = redirects.http.get(
          {
            hostname: 'localhost',
            port: server.address().port,
            path,
            family: 4,
            // Keep the host-change test independent of machine DNS/hosts configuration.
            lookup: (_hostname, _options, callback) => callback(null, '127.0.0.1', 4),
            // Redirect stripping mutates its header container; isolate every request.
            headers: Array.isArray(headers) ? [...headers] : { ...headers },
            sensitiveHeaders,
          },
          (res) => {
            let body = '';
            res.setEncoding('utf8');
            res.on('data', (chunk) => {
              body += chunk;
            });
            res.on('error', reject);
            res.on('end', () => {
              try {
                resolve(JSON.parse(body));
              } catch (error) {
                reject(error);
              }
            });
          },
        );
        req.on('error', reject);
        req.setTimeout(5000, () => req.destroy(new Error('Local redirect fixture timed out.')));
      });
    for (const sensitiveHeaders of [sameRealm, crossRealm]) {
      for (const headers of [allHeaders, Object.entries(allHeaders).flat()]) {
        for (const path of ['/', '/same-origin']) {
          const response = await request(path, headers, sensitiveHeaders);
          for (const [name, value] of Object.entries(allHeaders)) assert.equal(response[name.toLowerCase()], value);
        }
        const redirected = await request('/cross-host', headers, sensitiveHeaders);
        for (const name of Object.keys(credentials))
          assert.equal(redirected[name.toLowerCase()], undefined, `${name} must not cross hosts`);
        for (const [name, value] of Object.entries(ordinary)) assert.equal(redirected[name.toLowerCase()], value);
      }
    }
  },
);

test('documentation editor launcher rejects unsafe Windows arguments without launching a process', () => {
  const launcher = webpackRequire.resolve('launch-editor');
  const command = webpackRequire(join(dirname(launcher), 'construct-windows-launch-command.js'));
  for (const path of ['C:\\fixture\\%PATH%\\..', 'C:\\fixture\\bad\nname.ts', 'C:\\fixture\\bad\rname.ts'])
    assert.throws(() => command('code.cmd', [path]), /Cannot launch an editor/);
  assert.equal(
    command('code.cmd', ['-g', 'C:\\fixture folder\\[slug].ts:2:3']),
    'code.cmd -g "C:\\fixture folder\\[slug].ts:2:3"',
  );
});

test('desktop and hosted development both resolve the patched Vite 6 line', () => {
  for (const workspace of ['app', 'studio-server-web']) {
    const consumer = createRequire(new URL(`../../packages/${workspace}/package.json`, import.meta.url));
    const [major, minor, patch] = consumer('vite/package.json').version.split('.').map(Number);
    assert.equal(major, 6, 'do not silently combine a security repair with a Vite major migration');
    assert.ok(minor > 4 || (minor === 4 && patch >= 6), 'Vite must include the development server security fixes');
  }
});

test('concurrently rejects command injection through strings following shell comments', () => {
  for (const terminator of ['\n', '\r', '\u2028', '\u2029']) {
    assert.throws(() => shellQuote.quote(['echo', 'ok', { comment: 'note' }, `a${terminator}injected;#`]), TypeError);
    // parse() can produce a comment even when # occurs in the middle of a word.
    assert.throws(
      () => shellQuote.quote([...shellQuote.parse('echo http://example.com/#fragment'), `a${terminator}injected;#`]),
      TypeError,
    );
  }
  const tokens = ['echo', 'space in an argument', 'quote\'and"double', '$value; & |'];
  assert.deepEqual(shellQuote.parse(shellQuote.quote(tokens)), tokens);
  assert.equal(shellQuote.quote(['echo', { comment: 'note' }, 'ordinary text']), "echo #note 'ordinary text'");
});

test('Express proxy trust rejects IPv4 matches against short mapped/zero-leading IPv6 prefixes', () => {
  for (const subnet of ['::ffff:10.0.0.0/8', '::/1']) {
    const trust = proxyaddr.compile(subnet);
    for (const address of ['10.0.0.1', '203.0.113.1', '::ffff:203.0.113.1']) {
      assert.equal(trust(address), false, `${subnet} must not trust ${address}`);
    }
    const request = { socket: { remoteAddress: '203.0.113.1' }, headers: { 'x-forwarded-for': '10.0.0.1' } };
    assert.equal(proxyaddr(request, trust), '203.0.113.1');
  }
  for (const subnet of ['10.0.0.0/8', '::ffff:10.0.0.0/104']) {
    const trust = proxyaddr.compile(subnet);
    for (const address of ['10.0.0.1', '::ffff:10.0.0.1']) assert.equal(trust(address), true);
    for (const address of ['11.0.0.1', '::ffff:11.0.0.1']) assert.equal(trust(address), false);
  }
});

for (const vector of ['env', 'execArgv', 'filename']) {
  test(`Docusaurus workers ignore inherited ${vector} and remain usable`, () => {
    // Prototype mutation is confined to a disposable child. A timeout bounds
    // regressions; neither the test runner nor another test can be polluted.
    execFileSync(
      process.execPath,
      [fileURLToPath(new URL('./fixtures/tinypool-security.mjs', import.meta.url)), vector],
      {
        timeout: 15_000,
        stdio: 'pipe',
      },
    );
  });
}

for (const vector of ['braces', 'http-cache', 'image-size', 'joi']) {
  test(`build tool consumers reject malicious ${vector} input and preserve ordinary behavior`, () => {
    execFileSync(
      process.execPath,
      [fileURLToPath(new URL('./fixtures/dependency-parser-security.mjs', import.meta.url)), vector],
      { timeout: 15_000, stdio: 'pipe' },
    );
  });
}

for (const [vector, title] of [
  ['body-parser', 'Express consumers survive trailing compressed-body bytes and preserve valid parsing'],
  ['undici', 'Undici consumers reject excessive encodings without losing ordinary requests'],
  ['zod', 'Zod consumers enforce upper collection bounds before walking elements'],
  ['google-sdk', 'the pinned Google SDK preserves tool-schema requests with its scoped dependency refresh'],
]) {
  test(title, () => {
    execFileSync(
      process.execPath,
      [fileURLToPath(new URL('./fixtures/runtime-dependency-security.mjs', import.meta.url)), vector],
      { timeout: 15_000, stdio: 'pipe' },
    );
  });
}
