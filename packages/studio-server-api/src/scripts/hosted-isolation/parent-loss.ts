import assert from 'node:assert/strict';
import { spawn, execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { isMissingLinuxProcess, readLinuxProcessIdentity } from '../../hosted-execution/linux-process.js';

// Run in the candidate Linux image. A zombie is reported separately from a
// live process: stopped execution is necessary, but does not prove tree reaping.
if (!['linux', 'win32'].includes(process.platform)) throw new Error('Run this lifecycle proof on Linux or Windows.');
const exec = promisify(execFile);
const powershell = async (script: string) =>
  (
    await exec('pwsh.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], {
      windowsHide: true,
      timeout: 10_000,
    })
  ).stdout.trim();
const marker = process.argv.slice(2).find((argument) => !argument.startsWith('--'));
const detached = process.argv.includes('--detached');
if (marker) {
  // Keep the fixture's mutable library preparation out of the image layer.
  process.env.RIVET_RUNTIME_LIBRARIES_ROOT = path.join(path.dirname(marker), 'runtime-libraries');
  const settings = await import('../../app-settings/settings-repository.js');
  await settings.configureAppSettingsBackendForTests(
    (await import('../../app-settings/managed-settings-store.js')).createPostgresAppSettingsBackendFromEnv(),
  );
  const { HostedExecutionSupervisor } = await import('../../hosted-execution/supervisor.js');
  const { isolationFixture } = await import('./fixtures.js');
  const { InMemoryDatasetProvider } = await import('@valerypopoff/rivet2-node');
  const { initializeRuntimeLibrariesBackend, disposeRuntimeLibrariesBackend } = await import(
    '../../runtime-libraries/backend.js'
  );
  await settings.initializeAppSettingsRepositories();
  await initializeRuntimeLibrariesBackend();
  const supervisor = new HostedExecutionSupervisor({ size: 1 });
  try {
    await supervisor.prepare();
    const project = isolationFixture(`
      const child = require('node:child_process').spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], {
        stdio: 'ignore', windowsHide: true, detached: ${detached},
      });
      let entered = false;
      while (true) {
        if (!entered) {
          require('node:fs').writeFileSync(inputs.input.value, JSON.stringify({ worker: process.pid, descendant: child.pid }));
          entered = true;
        }
      }`);
    const result = await supervisor.run(
      { key: 'owned-loop', project, projectPath: '/owned/loop.rivet-project' },
      {
        inputs: { input: { type: 'string', value: marker } },
        context: {},
        environment: {},
        recording: false,
        recordingOptions: {},
        correlationId: 'owned-parent-loss',
        requestStartedNs: process.hrtime.bigint(),
      },
      { datasetProvider: new InMemoryDatasetProvider([]) },
    );
    assert.fail(`The busy loop returned before parent loss: ${result.failure?.message ?? result.status}`);
  } finally {
    await supervisor.close();
    await disposeRuntimeLibrariesBackend();
    await settings.configureAppSettingsBackendForTests(null);
  }
} else {
  // Storage outlives the deliberately killed execution owner, so its observer
  // can prove process settlement and still remove all owned fixture services.
  const { createManagedWorkflowSuiteHarness } = await import('../../tests/helpers/managed-workflow-suite-harness.js');
  const settingsFile = process.argv
    .find((argument) => argument.startsWith('--managed-settings='))
    ?.slice('--managed-settings='.length);
  const suite = await createManagedWorkflowSuiteHarness(
    settingsFile ? JSON.parse(await fs.readFile(settingsFile, 'utf8')) : undefined,
  );
  try {
    await suite.initialize();
    const storage = (await import('../../deployment-storage-settings.js')).readDeploymentStorageRuntimeSettingsSync();
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'rivet-parent-loss-'));
    const file = path.join(root, 'loop-entered.json');
    const owner = spawn(
      process.execPath,
      [...process.execArgv, fileURLToPath(import.meta.url), file, ...(detached ? ['--detached'] : [])],
      {
        stdio: 'inherit',
        env: {
          ...process.env,
          RIVET_APP_SETTINGS_BACKEND: 'postgres',
          RIVET_APP_SETTINGS_DATABASE_URL: storage.databaseConnectionString,
          RIVET_DEPLOYMENT_DATABASE_SSL_MODE: storage.databaseSslMode,
          RIVET_APP_SETTINGS_ENCRYPTION_KEY: 'isolated-workflow-fixture',
        },
      },
    );
    const exited = new Promise<void>((resolve) => owner.once('close', () => resolve()));
    type Identity = { state: string; birth: string };
    const identity = async (pid: number): Promise<Identity | undefined> => {
      if (process.platform === 'win32') {
        const value = await powershell(
          `try { $p=[Diagnostics.Process]::GetProcessById(${pid}); $null=$p.Handle; @{ state='R'; birth=[string]$p.StartTime.ToUniversalTime().Ticks } | ConvertTo-Json -Compress } catch [ArgumentException] { '' }`,
        );
        return value ? (JSON.parse(value) as Identity) : undefined;
      }
      return readLinuxProcessIdentity(pid);
    };
    const childrenOf = async (pid: number): Promise<number[]> => {
      if (process.platform === 'win32')
        return JSON.parse(
          await powershell(
            `ConvertTo-Json -Compress -InputObject @(Get-CimInstance Win32_Process -Filter 'ParentProcessId=${pid}' | Select-Object -ExpandProperty ProcessId)`,
          ),
        ) as number[];
      try {
        const value = (await fs.readFile(`/proc/${pid}/task/${pid}/children`, 'utf8')).trim();
        return value ? value.split(/\s+/).map(Number) : [];
      } catch (error) {
        if (isMissingLinuxProcess(error)) return [];
        throw error;
      }
    };
    const owned = new Map<number, Identity>();
    const deadline = (ms: number) => performance.now() + ms;
    try {
      let entered: { worker: number; descendant: number } | undefined;
      const startedBy = deadline(30_000);
      while (!entered) {
        try {
          entered = JSON.parse(await fs.readFile(file, 'utf8'));
        } catch {}
        assert.ok(
          owner.exitCode === null && owner.signalCode === null,
          'Execution owner exited before entering the authored loop.',
        );
        assert.ok(performance.now() < startedBy, 'The actual authored loop was not reached.');
        if (!entered) await delay(10);
      }
      const children = new Set([entered.worker, entered.descendant, ...(await childrenOf(owner.pid!))]);
      for (const pid of children) {
        for (const child of await childrenOf(pid)) children.add(child);
        assert.ok(children.size < 256, 'Unexpected fixture descendant count.');
      }
      for (const pid of children) {
        const birth = await identity(pid);
        assert.ok(birth, 'Owned process exited before the parent-loss checkpoint.');
        owned.set(pid, birth);
      }
      assert.ok(owner.kill('SIGKILL'));
      await exited;
      const stoppedBy = deadline(12_000);
      while (performance.now() < stoppedBy) {
        if ((await Promise.all([...owned.keys()].map(identity))).every((value) => !value)) break;
        await delay(20);
      }
      const remaining = (
        await Promise.all(
          [...owned].map(async ([pid, birth]) => {
            const current = await identity(pid);
            return current?.birth === birth.birth ? { pid, ...current } : undefined;
          }),
        )
      ).filter((value) => value !== undefined);
      const result = {
        probeIsPid1: process.pid === 1,
        platform: process.platform,
        actualLoopEntered: true,
        detached,
        ownerKilled: true,
        runningWorkStopped: remaining
          .filter((value) => value.pid === entered.worker || value.pid === entered.descendant)
          .every((value) => value.state === 'Z'),
        allOwnedProcessesReaped: !remaining.length,
        remaining,
        productionQualified: false,
      };
      console.log(JSON.stringify(result));
      if (remaining.length) process.exitCode = 2;
    } finally {
      if (owner.exitCode === null && owner.signalCode === null) owner.kill('SIGKILL');
      await exited;
      for (const [pid, birth] of owned) {
        const current = await identity(pid);
        if (current?.birth === birth.birth && current.state !== 'Z') process.kill(pid, 'SIGKILL');
      }
      await fs.rm(root, { recursive: true, force: true });
    }
  } finally {
    await suite.cleanupWorkflowSuite();
  }
}
