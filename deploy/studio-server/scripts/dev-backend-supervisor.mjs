import { runBackendSupervisor } from '../images/api/backend-supervisor.mjs';
import { fileURLToPath } from 'node:url';

export function devBackendSupervisorOptions(workspaceRoot = '/workspace', env = process.env) {
  const bootstrapOptions =
    `${env.NODE_OPTIONS ?? ''} --import=${workspaceRoot}/packages/studio-server-bootstrap/bootstrap.mjs`.trim();

  return {
    apiCommand: [
      process.execPath,
      `${workspaceRoot}/deploy/studio-server/scripts/watch-api-workspace-dependencies.mjs`,
    ],
    executorCommand: [process.execPath, `${workspaceRoot}/packages/studio-server-executor/build/watch-executor.cjs`],
    executorCwd: workspaceRoot,
    apiEnvOverrides: { NODE_OPTIONS: bootstrapOptions },
    executorEnvOverrides: {
      NODE_OPTIONS: '',
      RIVET_EXECUTOR_CHILD_NODE_OPTIONS: bootstrapOptions,
    },
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1])
  process.exitCode = await runBackendSupervisor(devBackendSupervisorOptions());
