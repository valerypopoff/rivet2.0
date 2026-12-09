import type { CommandTreeDiagnostic, settleOwnedCommandTree } from './owned-command-tree.mjs';

export type ManagedGateCommandOptions = {
  cwd?: string;
  input?: string;
  capture?: boolean;
  allowFailure?: boolean;
  env?: NodeJS.ProcessEnv;
  signal?: AbortSignal;
  killAfterMs?: number;
  settleTree?: boolean;
  retainOnFailure?: boolean;
  maxOutputBytes?: number;
  timeoutMs?: number;
  onOutput?: (chunk: Buffer, stream: 'stdout' | 'stderr') => void;
  onSettlement?: (diagnostic: CommandTreeDiagnostic) => void;
};
export function runManagedGateCommand(
  program: string,
  args: string[],
  options?: ManagedGateCommandOptions,
): Promise<{ exitCode: number; stdout: string; stderr: string }>;
export function createManagedGateCommand(options?: {
  spawnProcess?: typeof import('node:child_process').spawn;
  platform?: string;
  signalProcess?: typeof process.kill;
  settleCommandTree?: typeof settleOwnedCommandTree;
  now?: () => number;
}): typeof runManagedGateCommand;
export function withManagedGateSignal<T>(signal: AbortSignal | undefined, action: () => Promise<T>): Promise<T>;
export function managedGateSignal(): AbortSignal | undefined;
export function waitForManagedGateCommands(): Promise<void>;
