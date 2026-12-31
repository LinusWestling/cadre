import { fileURLToPath } from 'node:url';
import type { EventMap, EventTopic, PermissionRequest } from '@aieditor/shared';
import { EventBus } from '../../src/core/events.ts';
import { createLogger } from '../../src/core/log.ts';
import { AcpBackend } from '../../src/modules/agents/acp/backend.ts';
import { ACP_PROFILES } from '../../src/modules/agents/acp/profiles.ts';
import { LiveSessionRegistry } from '../../src/modules/sessions/live.ts';
import { SettingsStore } from '../../src/modules/settings/store.ts';
import { tempDir } from './tmp.ts';

export const FIXTURE = fileURLToPath(new URL('../fixtures/acp-agent.mjs', import.meta.url));
const log = createLogger('test', true);

export async function setupAcp(env: Record<string, string> = {}, existingDataDir?: string) {
  const dataDir = existingDataDir ?? (await tempDir());
  const bus = new EventBus();
  const events: Array<{ topic: EventTopic; data: unknown }> = [];
  bus.onAny((topic, data) => events.push({ topic, data }));
  const settings = new SettingsStore(dataDir);
  await settings.load();
  const reg = new LiveSessionRegistry({
    dataDir,
    bus,
    log,
    settings,
    env: () => ({ PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '', ...env }),
  });
  await reg.load();
  for (const profile of Object.values(ACP_PROFILES)) {
    reg.registerBackend(
      new AcpBackend(profile, {
        resolveLaunch: () => ({ command: process.execPath, args: [FIXTURE], env, mock: false }),
        log,
        appVersion: 'test',
        timeouts: { kill: 500 },
      }),
    );
  }
  const permission = () =>
    new Promise<PermissionRequest>((resolve) => {
      const off = bus.onAny((topic, data) => {
        if (topic === 'permission.requested') {
          off();
          resolve(data as EventMap['permission.requested']);
        }
      });
    });
  return { reg, bus, events, dataDir, settings, permission };
}
