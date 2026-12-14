/** Connectors: MCP servers the app adds to every agent session, whatever the harness. */
import { z } from 'zod';
import { CONNECTOR_NAME_RE, CONNECTOR_TRANSPORTS, type Connector } from '../domain/connectors.ts';
import { def } from './def.ts';
import { empty } from './schemas.ts';

const name = z.string().regex(CONNECTOR_NAME_RE, 'use letters, digits, - and _ (max 64)');
/** A value, or `null` to keep the value already stored under that name (the client never holds stored values). */
const secrets = z.record(z.string().min(1).max(256), z.string().max(8192).nullable());

export const connectorMethods = {
  'connectors.list': def<Connector[]>()(empty, 'device'),
  /** Add a connector, or replace the one called `replaces` (which may also rename it). */
  'connectors.save': def<Connector[]>()(
    z
      .object({
        replaces: name.optional(),
        connector: z
          .object({
            name,
            enabled: z.boolean(),
            transport: z.enum(CONNECTOR_TRANSPORTS),
            command: z.string().min(1).max(4096).optional(),
            args: z.array(z.string().max(4096)).max(64).optional(),
            url: z.string().min(1).max(4096).optional(),
            env: secrets.optional(),
            headers: secrets.optional(),
          })
          .strict(),
      })
      .strict(),
    'desktop',
  ),
  'connectors.setEnabled': def<Connector[]>()(z.object({ name, enabled: z.boolean() }).strict(), 'desktop'),
  'connectors.remove': def<Connector[]>()(z.object({ name }).strict(), 'desktop'),
} as const;
