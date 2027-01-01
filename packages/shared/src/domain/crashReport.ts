/** Bounded error data for local process IPC. The desktop sender independently allowlists its output. */
export interface CrashError {
  name?: string;
  code?: string;
  stack?: string;
  cause?: CrashError;
  errors?: CrashError[];
}

export function describeCrashError(error: unknown): CrashError {
  let remaining = 8;
  const seen = new Set<object>();
  function visit(value: unknown): CrashError | undefined {
    if (remaining <= 0) return;
    remaining--;
    try {
      if (!(value instanceof Error)) return { name: 'NonError' };
      if (seen.has(value)) return;
      seen.add(value);
      const read = (key: string) => Object.getOwnPropertyDescriptor(value, key)?.value as unknown;
      const name =
        read('name') ?? Object.getOwnPropertyDescriptor(Object.getPrototypeOf(value), 'name')?.value;
      const stack = value.stack;
      const code = read('code');
      const cause = read('cause');
      const errors = read('errors');
      return {
        name: typeof name === 'string' && name.length <= 48 ? name : undefined,
        code: typeof code === 'string' && code.length <= 48 ? code : undefined,
        stack: typeof stack === 'string' && stack.length <= 8192 ? stack : undefined,
        cause: cause === undefined ? undefined : visit(cause),
        errors: Array.isArray(errors)
          ? errors.slice(0, 7).flatMap((child: unknown) => visit(child) ?? [])
          : undefined,
      };
    } catch {
      return {};
    }
  }
  return visit(error) ?? {};
}
