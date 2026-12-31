import { type ChildProcess, spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import os from 'node:os';
import {
  BACKEND_PROVIDER,
  type BackendId,
  HARNESSES,
  type HarnessCommand,
  harnessArgv,
  PROVIDERS,
} from '@aieditor/shared';
import { RpcFailure } from '../../core/errors.ts';
import { writeJson } from '../../core/jsonFile.ts';
import type { Logger } from '../../core/log.ts';
import type { LaunchSpec } from './backend.ts';
import { agentEnv } from './env.ts';
import { resolveArgv } from './launch.ts';

const COMMAND_MS = 20_000;

/**
 * The API keys agents run on. A CLI that can keep its own key gets it through its own command; for the others
 * the daemon keeps it in a file only this user can read and sets it in the CLI's environment. A key never
 * reaches a client, a log or a command line.
 */
export class ApiKeys {
  #file: string;
  #log: Logger;
  #keys: Partial<Record<BackendId, string>> = {};
  /** One change at a time: a removal must not overtake the save before it. */
  #tail: Promise<unknown> = Promise.resolve();
  #running = new Set<ChildProcess>();
  #stopped = false;

  constructor(file: string, log: Logger) {
    this.#file = file;
    this.#log = log;
    try {
      const saved: unknown = JSON.parse(readFileSync(file, 'utf8'));
      if (saved && typeof saved === 'object')
        for (const id of Object.keys(HARNESSES) as BackendId[]) {
          const key = (saved as Record<string, unknown>)[id];
          if (typeof key === 'string' && key) this.#keys[id] = key;
        }
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') log.warn('the saved API keys could not be read');
    }
  }

  /** What a launch of this CLI needs to run on the key kept here; null without one. */
  env(backend: BackendId): Record<string, string> | null {
    const key = this.#keys[backend];
    const spec = HARNESSES[backend].apiKey;
    return key && spec ? { ...spec.with, [spec.env]: key } : null;
  }

  set(backend: BackendId, key: string | null, launch: LaunchSpec & { installed?: boolean }): Promise<void> {
    const change = this.#tail.then(() => this.#change(backend, key, launch));
    this.#tail = change.catch(() => {});
    return change;
  }

  /** The daemon stops: end the CLI command that runs, and start no more. */
  async stop(): Promise<void> {
    this.#stopped = true;
    for (const child of this.#running) child.kill();
    await this.#tail;
  }

  async #change(backend: BackendId, key: string | null, launch: LaunchSpec & { installed?: boolean }) {
    const spec = HARNESSES[backend].apiKey;
    if (!spec) throw new RpcFailure('unsupported', 'This agent does not take an API key.');
    // Taking a key out of our own file needs no CLI.
    if (launch.installed === false && (key || spec.cli))
      throw new RpcFailure('unsupported', 'Install the agent first.');
    // The mock has no key store: a real CLI must never be changed from a dev or QA run.
    if (spec.cli && !launch.mock) {
      await (key
        ? this.#run(backend, spec.cli.save, launch, { env: spec.env, key, stdin: spec.cli.stdin })
        : this.#run(backend, spec.cli.remove, launch));
      return;
    }
    const before = this.#keys;
    const next = { ...before };
    if (key) next[backend] = key;
    else delete next[backend];
    // The key is safe on disk before the account is given up for it.
    await writeJson(this.#file, next);
    if (key && spec.signOut && !launch.mock)
      try {
        await this.#run(backend, spec.signOut, launch);
      } catch (e) {
        await writeJson(this.#file, before);
        throw e;
      }
    this.#keys = next;
  }

  #run(
    backend: BackendId,
    command: HarnessCommand,
    launch: LaunchSpec,
    secret?: { env: string; key: string; stdin?: boolean | undefined },
  ): Promise<void> {
    if (this.#stopped) return Promise.reject(new RpcFailure('agent_failed', 'The app is closing.'));
    const argv = harnessArgv(backend, command, launch);
    const target =
      'argv' in command
        ? resolveArgv(argv)
        : { command: argv[0] ?? '', args: argv.slice(1), env: launch.env };
    const child = spawn(target.command, target.args, {
      cwd: os.tmpdir(),
      env: { ...agentEnv(), ...target.env, ...(secret && !secret.stdin ? { [secret.env]: secret.key } : {}) },
      stdio: ['pipe', 'ignore', 'ignore'],
      timeout: COMMAND_MS,
      windowsHide: true,
    });
    this.#running.add(child);
    // A CLI that ends without reading its input closes the pipe: its exit code says what happened.
    child.stdin.on('error', () => {});
    child.stdin.end(secret?.stdin ? secret.key : undefined);
    return new Promise((resolve, reject) => {
      const failed = (why: string) => {
        // What the CLI printed can repeat the key, so it is not kept.
        this.#log.warn('a key command failed', { backend, why });
        const { label } = PROVIDERS[BACKEND_PROVIDER[backend]];
        reject(new RpcFailure('agent_failed', `${label} did not accept the change. ${why}`));
      };
      child.on('error', (e) => {
        this.#running.delete(child);
        failed((e as NodeJS.ErrnoException).code ?? 'It could not start.');
      });
      child.on('close', (code, signal) => {
        this.#running.delete(child);
        if (code === 0) resolve();
        else failed(signal ? 'It was stopped before it was done.' : `It ended with code ${code}.`);
      });
    });
  }
}
