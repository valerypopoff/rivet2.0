import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const source = import.meta.url.endsWith('.ts');
export function executionNodeArguments(entry: 'process-worker' | 'process-guardian', version?: number): string[] {
  if (entry === 'process-worker')
    return [
      fileURLToPath(new URL(`./bootstrap.${source ? 'ts' : 'js'}`, import.meta.url)),
      fileURLToPath(new URL(`./process-worker.${source ? 'ts' : 'js'}`, import.meta.url)),
      String(version),
      source ? 'source' : 'compiled',
    ];
  return [
    ...(source ? ['--import', import.meta.resolve('tsx')] : []),
    fileURLToPath(new URL(`./${entry}.${source ? 'ts' : 'js'}`, import.meta.url)),
  ];
}
export function executionOwnerPath(): string {
  const local = fileURLToPath(
    new URL(
      source ? '../../dist/studio-server-api/src/hosted-execution/native/execution-owner' : './native/execution-owner',
      import.meta.url,
    ),
  );
  return existsSync(local) ? local : '/opt/rivet/hosted-execution-owner';
}
