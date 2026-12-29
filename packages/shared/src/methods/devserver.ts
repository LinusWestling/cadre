/** Dev servers (D11, D16). */
import { z } from 'zod';
import type { DevServerConfig, DevServerLog, DevServerState } from '../domain/system.ts';
import { def } from './def.ts';
import { repoId, repoOnly } from './schemas.ts';

export const devserverMethods = {
  'devserver.configs': def<DevServerConfig[]>()(repoOnly, 'desktop'),
  'devserver.saveConfigs': def<DevServerConfig[]>()(
    z
      .object({
        repoId,
        configs: z
          .array(
            z
              .object({
                id: z.string().min(1).max(64),
                name: z.string().min(1).max(100),
                command: z.string().min(1).max(2000),
                cwd: z.string().max(4096).optional(),
                port: z.number().int().min(1).max(65535),
                env: z.record(z.string().max(256), z.string().max(8192)).optional(),
              })
              .strict(),
          )
          .max(50),
      })
      .strict(),
    'desktop',
  ),
  'devserver.state': def<DevServerState[]>()(
    z.object({ repoId, scope: z.enum(['managed', 'external', 'known']).optional() }).strict(),
    'desktop',
  ),
  'devserver.takeOver': def<null>()(z.object({ repoId, requestId: z.string().uuid() }).strict(), 'desktop'),
  'devserver.start': def<DevServerState>()(z.object({ repoId, configId: z.string() }).strict(), 'desktop'),
  /** External servers require the displayed instanceId. Managed configs use their own id. */
  'devserver.stop': def<DevServerState>()(
    z
      .object({
        repoId,
        configId: z.string(),
        pid: z.number().int().positive().optional(),
        instanceId: z.string().uuid().optional(),
      })
      .strict(),
    'desktop',
  ),
  'devserver.logTail': def<DevServerLog>()(z.object({ repoId, configId: z.string() }).strict(), 'desktop'),
  'devserver.logs': def<string>()(
    z.object({ repoId, configId: z.string(), tail: z.number().int().min(1).max(10_000).optional() }).strict(),
    'desktop',
  ),
} as const;
