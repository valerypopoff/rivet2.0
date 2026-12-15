export async function withScopedEnv<T extends string, Result>(
  keys: readonly T[],
  overrides: Partial<Record<T, string | undefined>>,
  run: () => Promise<Result> | Result,
): Promise<Result> {
  const previous = new Map(keys.map((key) => [key, process.env[key]] as const));
  try {
    for (const key of keys) {
      const value = overrides[key];
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    return await run();
  } finally {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

export async function withArgv(argv: string[], run: () => Promise<void> | void) {
  const previous = process.argv;
  process.argv = argv;

  try {
    await run();
  } finally {
    process.argv = previous;
  }
}
