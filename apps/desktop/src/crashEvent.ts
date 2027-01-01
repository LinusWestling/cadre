import { getSystemErrorMap } from 'node:util';
import { APP_SLUG, isBeta } from '@aieditor/shared';

export type CrashProcess = 'main' | 'renderer' | 'daemon';
export type CrashFiles = ReadonlyMap<string, string>;

const types = new Set([
  'Error',
  'AggregateError',
  'EvalError',
  'RangeError',
  'ReferenceError',
  'SyntaxError',
  'TypeError',
  'URIError',
  'AbortError',
  'NonError',
  'WebAssembly.CompileError',
  'WebAssembly.LinkError',
  'WebAssembly.RuntimeError',
]);
const codes = new Set([
  ...[...getSystemErrorMap().values()].map(([code]) => code),
  'ERR_ASSERTION',
  'ERR_INVALID_ARG_TYPE',
  'ERR_INVALID_ARG_VALUE',
  'ERR_OUT_OF_RANGE',
  'ERR_STREAM_DESTROYED',
  'ERR_STREAM_PREMATURE_CLOSE',
  'ABORT_ERR',
]);
const functions = new Set([
  'startDaemon',
  'openWindow',
  'createWindow',
  'load',
  'adoptShellPath',
  'configFromEnv',
]);
const exitReasons = new Set([
  'unexpected-exit',
  'abnormal-exit',
  'killed',
  'crashed',
  'oom',
  'launch-failed',
  'integrity-failure',
  'memory-eviction',
]);

interface Frame {
  filename: string;
  abs_path: string;
  function?: string;
  lineno: number;
  colno: number;
  in_app: true;
}

interface Exception {
  type: string;
  value?: string;
  stacktrace?: { frames: Frame[] };
  mechanism?: {
    type: 'generic' | 'chained';
    exception_id: number;
    parent_id?: number;
    source?: 'cause' | 'errors';
    is_exception_group?: true;
  };
}

function framesFrom(stack: unknown, files: CrashFiles): Frame[] {
  if (typeof stack !== 'string' || stack.length > 8192) return [];
  const frames: Frame[] = [];
  for (const line of stack.split('\n').slice(1)) {
    if (frames.length === 16) break;
    const frame = /^\s+at (?:async )?(?:(.+) \((.+)\)|(.+))$/.exec(line);
    if (!frame) continue;
    const location = /^(.+):(\d{1,8}):(\d{1,8})$/.exec(frame[2] ?? frame[3] ?? '');
    if (!location) continue;
    const filename = files.get(location[1] ?? '');
    if (!filename) continue;
    const name = frame[1] ?? '';
    frames.push({
      filename,
      abs_path: `app:///${filename}`,
      function: functions.has(name) ? name : undefined,
      lineno: Number(location[2]),
      colno: Number(location[3]),
      in_app: true,
    });
  }
  return frames.reverse();
}

/** The only path from arbitrary error data to the outgoing exception schema. */
export function scrubCrashError(error: unknown, files: CrashFiles): Exception[] {
  let nextId = 0;
  const seen = new Set<object>();
  const values: Exception[] = [];
  function visit(value: unknown, parent_id?: number, source?: 'cause' | 'errors') {
    if (nextId >= 8 || value === null || typeof value !== 'object' || seen.has(value)) return;
    seen.add(value);
    const exception_id = nextId++;
    const read = (key: string) => Object.getOwnPropertyDescriptor(value, key)?.value as unknown;
    const name = read('name');
    const code = read('code');
    const frames = framesFrom(read('stack'), files);
    const type = typeof name === 'string' && types.has(name) ? name : 'Error';
    visit(read('cause'), exception_id, 'cause');
    const errors = read('errors');
    if (Array.isArray(errors)) {
      for (let index = 0; index < Math.min(errors.length, 7); index++) {
        visit(errors[index], exception_id, 'errors');
      }
    }
    values.push({
      type,
      value: typeof code === 'string' && codes.has(code) ? code : undefined,
      stacktrace: frames.length ? { frames } : undefined,
      mechanism: {
        type: parent_id === undefined ? 'generic' : 'chained',
        exception_id,
        parent_id,
        source,
        is_exception_group: type === 'AggregateError' ? true : undefined,
      },
    });
  }
  visit(error);
  return values;
}

export function scrubCrashExit(reason: unknown, code: unknown): Exception[] {
  if (typeof reason !== 'string' || !exitReasons.has(reason)) return [];
  if (typeof code !== 'number' || !Number.isInteger(code) || code < -2147483648 || code > 4294967295)
    return [];
  return [{ type: 'ProcessExit', value: `${reason} (${code})` }];
}

export interface CrashBuild {
  version: string;
  osName: string;
  osVersion: string;
  arch: string;
}

export function crashEvent(build: CrashBuild, process: CrashProcess, values: Exception[]) {
  const channel = isBeta(build.version) ? 'beta' : 'official';
  return {
    platform: 'javascript',
    level: 'error',
    environment: channel,
    release: `${APP_SLUG}@${build.version}`,
    tags: { channel, process, arch: build.arch },
    contexts: { os: { name: build.osName, version: build.osVersion } },
    sdk: { name: `${APP_SLUG}.desktop`, version: '1.0.0', settings: { infer_ip: 'never' } },
    exception: { values },
  };
}

export type CrashEvent = ReturnType<typeof crashEvent>;
