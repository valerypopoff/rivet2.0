import type { ChildProcess, SpawnOptions } from 'node:child_process';
export function spawnOwnedWindowsCommand(
  program: string,
  args: string[],
  options: SpawnOptions & { retainOnFailure?: boolean; stopOnInputClose?: boolean },
): ChildProcess;
export function tryKill(child: ChildProcess): boolean;
export type CommandTreeObservation = {
  reason:
    | 'inspection-not-started'
    | 'inspection-failed'
    | 'invalid-process'
    | 'signal-failed'
    | 'adapter-unreadable'
    | 'adapter-failed'
    | 'process-table-scan'
    | 'process-table-limit'
    | 'process-stat-unreadable'
    | 'process-stat-malformed'
    | 'process-list-unreadable'
    | 'live-group'
    | 'group-absent'
    | 'group-stopped';
  errorCode?: string;
};
export type CommandTreeDiagnostic = Readonly<{
  confirmed: boolean;
  platform: string;
  allocatedMs: number;
  elapsedMs: number;
  reason: CommandTreeObservation['reason'] | 'settlement-timeout' | 'settled';
  lastObservation: CommandTreeObservation['reason'];
  errorCode?: string;
}>;
type LinuxObservationOptions = {
  isSettled?: () => boolean;
  onObservation?: (observation: CommandTreeObservation) => void;
  list?: (path: string) => Promise<string[]>;
  read?: (path: string, encoding: 'utf8') => Promise<string>;
};
export function inspectLinuxProcessGroup(group: number, options?: LinuxObservationOptions): Promise<boolean | null>;
export function settleOwnedCommandTree(
  child: ChildProcess,
  timeoutMs?: number,
  options?: {
    platform?: string;
    signalProcess?: typeof process.kill;
    spawnProcess?: typeof import('node:child_process').spawn;
    inspectLinuxGroup?: typeof inspectLinuxProcessGroup;
    now?: () => number;
    deadline?: number;
    onDiagnostic?: (diagnostic: CommandTreeDiagnostic) => void;
  },
): Promise<boolean>;
export function stopOwnedCommandTree(
  child: ChildProcess,
  options: {
    spawnProcess: typeof import('node:child_process').spawn;
    platform: string;
    onHelper: (child: ChildProcess) => void;
    signalProcess: typeof process.kill;
    isSettled: () => boolean;
    inspectLinuxGroup?: typeof inspectLinuxProcessGroup;
    onObservation?: (observation: CommandTreeObservation) => void;
  },
): Promise<boolean>;
