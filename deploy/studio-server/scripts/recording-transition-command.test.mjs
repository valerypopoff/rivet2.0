// test-style: fixture-read: reads only the private configuration, receipts and child output created by these tests.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createHash, randomUUID } from 'node:crypto';
import {
  validateRecordingTransitionConfiguration,
  readRecordingTransitionConfiguration,
  resolveRecordingTransitionBootstrap,
} from './lib/recording-transition-command.mjs';
import { runManagedGateCommand } from './lib/managed-gate-command.mjs';
import { spawnOwnedWindowsCommand, tryKill } from './lib/owned-command-tree.mjs';

const identity = { context: 'production', namespace: 'rivet', release: 'rivet', namespaceUid: 'owned-namespace' };
const envSpelling = (name) => (process.platform === 'win32' ? name.toLowerCase() : name);
const configuration = () => ({
  protocol: 1,
  identity,
  storageIdentity: 'a'.repeat(64),
  settings: {
    databaseUrl: { value: 'postgres://test@127.0.0.1/rivet' },
    encryptionKey: { environment: 'RIVET_TEST_TRANSITION_KEY' },
    sslMode: 'disable',
  },
});
async function fixture(t) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'rivet-transition-')));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const file = path.join(root, 'connection.json');
  await fs.writeFile(file, JSON.stringify(configuration()), { mode: 0o600 });
  return { root, file };
}

async function assertStopped(pid) {
  const deadline = Date.now() + 5000;
  for (;;) {
    let alive = true;
    try {
      process.kill(pid, 0);
    } catch (error) {
      if (error.code === 'ESRCH') alive = false;
      else throw error;
    }
    if (alive && process.platform === 'linux') {
      const state = await fs.readFile(`/proc/${pid}/stat`, 'utf8').catch((error) => {
        if (error.code === 'ENOENT' || error.code === 'ESRCH') return '';
        throw error;
      });
      alive = state !== '' && !/\) [ZX] /.test(state);
    }
    if (!alive) return;
    assert.ok(Date.now() < deadline, 'Strict release owner must settle its descendants');
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

test('transition configuration rejects unknown executable/environment hooks and mismatched installation without exposing values', () => {
  const sentinel = 'SENSITIVE-CONFIGURATION-SENTINEL';
  for (const change of [
    (x) => (x.environment = { NODE_OPTIONS: sentinel }),
    (x) => (x.settings.databaseUrl = { value: sentinel, command: 'shell' }),
    (x) => (x.identity.namespaceUid = 'foreign'),
    (x) => (x.settings.sslMode = sentinel),
    (x) => (x.proxy = { executable: sentinel }),
    (x) => (x.protocol = 2),
    (x) => (x.storageIdentity = [x.storageIdentity]),
    (x) => (x.settings.encryptionKey = { kubernetesSecret: { name: null, key: 123 } }),
    (x) => (x.settings.previousEncryptionKey = null),
  ]) {
    const value = structuredClone(configuration());
    change(value);
    assert.throws(
      () => validateRecordingTransitionConfiguration(value, identity),
      (error) =>
        error.message === 'Recording transition configuration is invalid.' && !String(error).includes(sentinel),
    );
  }
  assert.deepEqual(validateRecordingTransitionConfiguration(configuration(), identity), configuration());
});

test('private bootstrap reads a bounded pinned regular file and resolves only explicit secret references', async (t) => {
  const f = await fixture(t),
    bytes = await fs.readFile(f.file);
  const digest = `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
  const config = await readRecordingTransitionConfiguration(f.file, identity, digest);
  await assert.rejects(
    readRecordingTransitionConfiguration(f.file, identity, 'sha256:' + 'b'.repeat(64)),
    /configuration is invalid/,
  );
  await assert.rejects(readRecordingTransitionConfiguration(f.root, identity), /configuration is invalid/);
  const before = JSON.stringify(process.env);
  config.settings.databaseUrl = { kubernetesSecret: { name: 'storage', key: 'url' } };
  config.settings.encryptionKey = { kubernetesSecret: { name: 'storage', key: 'key' } };
  let reads = 0;
  const result = await resolveRecordingTransitionBootstrap(config, {
    environment: {},
    run: async (program, args, options) => {
      reads++;
      assert.equal(program, 'kubectl');
      assert.deepEqual(args.slice(0, 4), ['--context', 'production', '--namespace', 'rivet']);
      assert.equal(options.capture, true);
      return {
        stdout: JSON.stringify({
          data: {
            url: Buffer.from('postgres://fixture/db\n').toString('base64'),
            key: Buffer.from('private-key\r\n').toString('base64'),
          },
        }),
      };
    },
  });
  assert.equal(reads, 1);
  assert.equal(result.environment.RIVET_APP_SETTINGS_DATABASE_URL, 'postgres://fixture:5432/db');
  assert.equal(result.environment.RIVET_APP_SETTINGS_ENCRYPTION_KEY, 'private-key');
  assert.equal(JSON.stringify(process.env), before);
  const literal = {
    ...configuration(),
    settings: {
      databaseUrl: { value: '  postgres://fixture@127.0.0.1/db?application_name=transition\n' },
      encryptionKey: { value: ' fixture\nkey\r\n' },
      sslMode: 'disable',
    },
  };
  const literalResult = await resolveRecordingTransitionBootstrap(literal);
  assert.equal(
    literalResult.environment.RIVET_APP_SETTINGS_DATABASE_URL,
    'postgres://fixture@127.0.0.1:5432/db?application_name=transition',
  );
  assert.equal(literalResult.environment.RIVET_APP_SETTINGS_ENCRYPTION_KEY, 'fixture\nkey');
  for (const environment of [
    { [envSpelling('RIVET_TEST_TRANSITION_KEY')]: ' fixture-key\r\n' },
    { rivet_test_transition_key: 'shadow-key', RIVET_TEST_TRANSITION_KEY: 'fixture-key' },
  ]) {
    const environmentResult = await resolveRecordingTransitionBootstrap(
      { ...literal, settings: { ...literal.settings, encryptionKey: { environment: 'RIVET_TEST_TRANSITION_KEY' } } },
      { environment },
    );
    assert.equal(environmentResult.environment.RIVET_APP_SETTINGS_ENCRYPTION_KEY, 'fixture-key');
  }
  await assert.rejects(
    resolveRecordingTransitionBootstrap({
      ...literal,
      settings: { ...literal.settings, databaseUrl: { value: 'postgres://fixture@127.0.0.1' } },
    }),
    /name its database/,
  );
  for (const address of [
    'postgres://fixture@127.0.0.1/db?host=foreign.example.test',
    'postgres://fixture@127.0.0.1/db?port=5444',
    'postgres:///db',
  ]) {
    await assert.rejects(
      resolveRecordingTransitionBootstrap({
        ...configuration(),
        settings: {
          databaseUrl: { value: address },
          encryptionKey: { value: 'fixture' },
          sslMode: 'disable',
        },
      }),
      /URL host and port/,
    );
  }
});

test(
  'strict native owner preserves argument bytes and removes descendants which outlive their parent',
  { timeout: 20000 },
  async (t) => {
    const f = await fixture(t);
    const values = ['space value', 'quote"value', 'tail\\', '$literal`value'];
    const commandEnvironment = Object.fromEntries(
      Object.entries(process.env).filter(([key]) => key.toUpperCase() !== 'PATH'),
    );
    commandEnvironment[process.platform === 'win32' ? 'Path' : 'PATH'] =
      `${path.dirname(process.execPath)}${path.delimiter}${process.env.PATH ?? ''}`;
    const result = await runManagedGateCommand(
      path.basename(process.execPath),
      ['-e', 'process.stdout.write(JSON.stringify(process.argv.slice(1)))', ...values],
      { capture: true, env: commandEnvironment },
    );
    assert.deepEqual(JSON.parse(result.stdout), values);
    for (const stdio of ['ignore', 'inherit']) {
      const marker = path.join(f.root, `child-ready-${stdio}`);
      const child = `const fs=require('node:fs');fs.writeFileSync(${JSON.stringify(marker)},String(process.pid));setInterval(()=>{},1000)`;
      await runManagedGateCommand(
        process.execPath,
        [
          '-e',
          `const fs=require('node:fs');const {spawn}=require('node:child_process');spawn(process.execPath,['-e',${JSON.stringify(child)}],{stdio:${JSON.stringify(stdio)},detached:${process.platform === 'win32'},windowsHide:true}).unref();const t=setInterval(()=>{if(fs.existsSync(${JSON.stringify(marker)})){clearInterval(t)}},10)`,
        ],
        { capture: stdio === 'inherit', signal: t.signal },
      );
      // The process belongs to this test's creation chain, never a discovered name.
      await assertStopped(Number(await fs.readFile(marker, 'utf8')));
    }
  },
);

for (const cooperative of [true, false])
  test(
    `strict command interruption rejects ${cooperative ? 'cooperative zero exit' : 'ignored termination'} and settles native descendants`,
    { timeout: 20000 },
    async (t) => {
      const f = await fixture(t),
        marker = path.join(f.root, 'command-ready');
      const cancel = new AbortController();
      const child = `process.on('SIGTERM',()=>{});require('node:fs').writeFileSync(${JSON.stringify(marker)},String(process.pid));setInterval(()=>{},1000)`;
      const rejected = assert.rejects(
        runManagedGateCommand(
          process.execPath,
          [
            '-e',
            `process.on('SIGTERM',()=>{${cooperative ? 'process.exit(0)' : ''}});require('node:child_process').spawn(process.execPath,['-e',${JSON.stringify(child)}],{stdio:'ignore',detached:${process.platform === 'win32'},windowsHide:true}).unref();setInterval(()=>{},1000)`,
          ],
          { capture: true, retainOnFailure: true, signal: AbortSignal.any([cancel.signal, t.signal]) },
        ),
        /owned cancellation/,
      );
      const deadline = Date.now() + 10000;
      try {
        while (
          !(await fs.access(marker).then(
            () => true,
            () => false,
          ))
        ) {
          if (Date.now() >= deadline) throw Error('Owned command did not become ready for cancellation');
          t.signal.throwIfAborted();
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
      } finally {
        cancel.abort(Error('owned cancellation'));
      }
      await rejected;
      await assertStopped(Number(await fs.readFile(marker, 'utf8')));
    },
  );

test(
  'a failed output observer settles native descendants despite the retention policy',
  { timeout: 20000 },
  async (t) => {
    const f = await fixture(t);
    const marker = path.join(f.root, 'log-failure-child'),
      stop = path.join(f.root, 'stop-child');
    const original = Object.freeze(Error('owned output observer failed'));
    const descendant = `const fs=require('node:fs');process.on('SIGTERM',()=>{});fs.writeFileSync(${JSON.stringify(marker)},String(process.pid));setInterval(()=>{if(fs.existsSync(${JSON.stringify(stop)}))process.exit(0)},20)`;
    const parent = `const fs=require('node:fs');process.on('SIGTERM',()=>process.exit(17));require('node:child_process').spawn(process.execPath,['-e',${JSON.stringify(descendant)}],{stdio:'ignore',detached:${process.platform === 'win32'},windowsHide:true}).unref();let ready=false;setInterval(()=>{if(!ready&&fs.existsSync(${JSON.stringify(marker)})){ready=true;process.stdout.write('ready')}},10)`;
    let pid;
    try {
      await assert.rejects(
        runManagedGateCommand(process.execPath, ['-e', parent], {
          retainOnFailure: true,
          maxOutputBytes: 1024,
          signal: t.signal,
          onOutput() {
            throw original;
          },
        }),
        (error) => error === original,
      );
      pid = Number(await fs.readFile(marker, 'utf8'));
      await assertStopped(pid);
    } finally {
      // The private marker also lets a failed regression stop its own child.
      // Never look up or terminate unrelated processes by executable name.
      await fs.writeFile(stop, 'stop');
      pid ??= await fs.readFile(marker, 'utf8').then(Number, (error) => {
        if (error.code === 'ENOENT') return undefined;
        throw error;
      });
      if (pid) await assertStopped(pid);
    }
  },
);

test(
  'Windows jobs settle finite adapters and reject spontaneous proxy exit or owner death',
  { skip: process.platform !== 'win32', timeout: 30000 },
  async (t) => {
    const f = await fixture(t);
    for (const mode of ['shutdown', 'spontaneous-exit', 'owner-death', 'finite-adapter']) {
      const marker = path.join(f.root, `proxy-${mode}`);
      const exit = path.join(f.root, `exit-${mode}`);
      const descendant = `const fs=require('node:fs');fs.writeFileSync(${JSON.stringify(marker + '.tmp')},JSON.stringify({parent:process.ppid,child:process.pid}));fs.renameSync(${JSON.stringify(marker + '.tmp')},${JSON.stringify(marker)});setInterval(()=>{},1000)`;
      const parent = `const fs=require('node:fs');require('node:child_process').spawn(process.execPath,['-e',${JSON.stringify(descendant)}],{stdio:'inherit',detached:true,windowsHide:true}).unref();setInterval(()=>{if(fs.existsSync(${JSON.stringify(exit)}))process.exit(0)},10)`;
      const owner = spawnOwnedWindowsCommand(process.execPath, ['-e', parent], {
        cwd: f.root,
        env: process.env,
        stdio: ['pipe', 'pipe', 'pipe'],
        stopOnInputClose: true,
        allowNaturalExit: mode === 'finite-adapter',
      });
      let error,
        stderr = '';
      owner.on('error', (value) => {
        error = value;
      });
      owner.stdin.on('error', () => {});
      owner.stdout.resume();
      owner.stderr.on('data', (bytes) => {
        stderr += bytes;
      });
      const closed = new Promise((resolve) => owner.once('close', resolve));
      try {
        const deadline = Date.now() + 10000;
        while (
          !(await fs.access(marker).then(
            () => true,
            () => false,
          ))
        ) {
          if (error) throw error;
          if (owner.exitCode !== null) throw Error(`Owned proxy failed to start: ${stderr}`);
          if (Date.now() >= deadline) throw Error('Owned proxy did not become ready');
          t.signal.throwIfAborted();
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
        const pids = JSON.parse(await fs.readFile(marker, 'utf8'));
        if (mode === 'shutdown') owner.stdin.end();
        else if (mode === 'spontaneous-exit' || mode === 'finite-adapter') await fs.writeFile(exit, 'exit');
        else tryKill(owner);
        const code = await closed;
        if (mode === 'shutdown' || mode === 'finite-adapter') assert.equal(code, 0, stderr);
        else assert.notEqual(code, 0, 'Only a requested, confirmed shutdown may succeed');
        await assertStopped(pids.parent);
        await assertStopped(pids.child);
      } finally {
        tryKill(owner);
        await closed;
      }
    }
  },
);

test(
  'ordinary journaled failure retains its original receipt-managed observer for acceptance-only recovery',
  { timeout: 20000 },
  async (t) => {
    const f = await fixture(t),
      marker = path.join(f.root, 'observer-ready'),
      token = randomUUID();
    const observer = `const fs=require('node:fs');const http=require('node:http');const server=http.createServer((req,res)=>{res.end('owned');if(req.method==='POST'&&req.url==='/${token}')server.close(()=>process.exit(0));});server.listen(0,'127.0.0.1',()=>{fs.writeFileSync(${JSON.stringify(marker + '.tmp')},JSON.stringify({port:server.address().port}));fs.renameSync(${JSON.stringify(marker + '.tmp')},${JSON.stringify(marker)});});`;
    const parent = `const fs=require('node:fs');require('node:child_process').spawn(process.execPath,['-e',${JSON.stringify(observer)}],{stdio:'ignore',detached:true,windowsHide:true}).unref();setInterval(()=>{if(fs.existsSync(${JSON.stringify(marker)}))process.exit(17)},10)`;
    let url;
    let stopping;
    const stopObserver = () =>
      (stopping ??= (async () => {
        if (url) await (await fetch(url, { method: 'POST', signal: AbortSignal.timeout(3000) })).text();
      })());
    t.after(stopObserver);
    try {
      const rejected = assert.rejects(
        runManagedGateCommand(process.execPath, ['-e', parent], {
          capture: true,
          settleTree: true,
          retainOnFailure: true,
          signal: t.signal,
        }),
        /exit code 17/,
      );
      const deadline = Date.now() + 10000;
      while (
        !(await fs.access(marker).then(
          () => true,
          () => false,
        ))
      ) {
        if (Date.now() >= deadline) throw Error('Receipt-managed observer did not publish readiness');
        t.signal.throwIfAborted();
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      url = `http://127.0.0.1:${JSON.parse(await fs.readFile(marker, 'utf8')).port}/${token}`;
      await rejected;
      const response = await fetch(url, { signal: AbortSignal.timeout(3000) });
      assert.equal(response.status, 200);
      await response.text();
    } finally {
      await stopObserver();
    }
  },
);
