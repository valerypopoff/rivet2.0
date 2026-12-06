export function runManagedGateCommand(
  program: string,
  args: string[],
  options?: {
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
  },
): Promise<{ exitCode: number; stdout: string; stderr: string }>;
export function withManagedGateSignal<T>(signal: AbortSignal, action: () => Promise<T>): Promise<T>;
export function managedGateSignal(): AbortSignal | undefined;
export function waitForManagedGateCommands(): Promise<void>;
